import test from 'node:test';
import assert from 'node:assert/strict';
import app, { Board } from '../worker.js';
import { createRoom, joinRoom, mutateRoom, snapshot } from '../planner-model.js';
import { calendarStart, calendarFile } from '../public/calendar.js';

// Exercise the real HTTP routes with isolated request cookies and transactional storage.
// The live deployment smoke test exercises Cloudflare's own Durable Object implementation.
globalThis.WebSocketRequestResponsePair ??= class {};

function environment(provider={}) {
  const objects = new Map();
  const tasks = [];
  const env = {
    ...provider, tasks,
    BOARD: {
      idFromName: name => name,
      get(id) {
        if (!objects.has(id)) {
          let data = new Map();
          let pending = Promise.resolve();
          const storage = {
            async get(key) { return structuredClone(data.get(key)); },
            async put(key, value) { data.set(key, structuredClone(value)); },
            transaction(fn) {
              const update = pending.then(async () => {
                const staged = structuredClone(data);
                const result = await fn({
                  get: key => Array.isArray(key) ? new Map(key.map(k => [k, staged.get(k)])) : staged.get(key),
                  put: (k, v) => staged.set(k, v),
                  delete: k => staged.delete(k),
                });
                data = staged;
                return result;
              });
              pending = update.catch(() => {});
              return update;
            },
          };
          objects.set(id, new Board({ storage, waitUntil: task => tasks.push(task), getWebSockets: () => [], setWebSocketAutoResponse() {} }, env));
        }
        return objects.get(id);
      },
    },
    ASSETS: { fetch: () => new Response('Almost') },
  };
  return env;
}

test('activity drafts, event forecasts and verified opt-in reminders via provider fixtures', async () => {
  const calls = [], emails = [];
  const target = Math.floor(Date.now() / 1000) + 86400;
  const env = environment({ APP_OWNER_JWT: 'test-only', API_WORKER: { async fetch(request) {
    assert.equal(request.headers.get('Authorization'), 'Bearer test-only');
    const path = new URL(request.url).pathname, input = await request.json();
    calls.push(path);
    let data;
    if (path.endsWith('/chat-completion')) data = { choices: [{message:{ content: JSON.stringify({title:'Picnic',city:'Shanghai',outdoor:true}) }}] };
    else if (path.endsWith('/forecast')) {
      assert.equal(input.q, 'shanghai');
      data = [{dt:target-10800,temp:29,description:'cloudy',icon:'03d'}, {dt:target,temp:22,description:'clear',icon:'01d'}];
    } else if (path.endsWith('/places-search')) {
      assert.deepEqual(input,{q:'Indoor soccer near Pittsburgh',type:'search',hl:'en'});
      data={local_results:[{title:'Community Sports Center',address:'10 Main St',price:'$'}]};
    } else if (path.endsWith('/send')) { emails.push(input); data={id:'fixture'}; }
    else assert.fail(path);
    return Response.json({success:true,data});
  }}});
  async function call(path, input, cookie) {
    const r = await app.fetch(new Request('https://almost.example'+path, {
      method: input ? 'POST':'GET', headers:{Origin:'https://almost.example','Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
      ...(input?{body:JSON.stringify(input)}:{}),
    }),env);
    return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};
  }
  const draft=await call('/api/activity-draft',{text:'Picnic in Shanghai'});
  assert.equal(draft.status,200);
  assert.equal(draft.body.outdoor,true);
  assert.equal(draft.body.title,'Picnic');
  const activity=await call('/api/rooms',{...draft.body, firstOption:true,name:'Ada',startsAt:new Date(target*1000).toISOString()});
  const base='/api/rooms/'+activity.body.id, opt=activity.body.options[0].id;
  const guest=await call(base+'/join',{name:'Bo'});
  const ada=activity.cookie, bo=guest.cookie;
  const search={term:'Indoor soccer',area:'Pittsburgh',note:'never send private notes'};
  assert.equal((await call(base+'/alternatives',search)).status,401);
  assert.equal((await call(base+'/alternatives',search,ada)).status,409);
  assert.equal((await call(base+'/weather',{optionId:opt})).status,401);
  const forecast=await call(base+'/weather',{optionId:opt},ada);
  assert.equal(forecast.body.temp,22);
  await call(base+'/weather',{optionId:opt},bo);
  assert.equal(calls.filter(p=>p.endsWith('/forecast')).length,1);
  const reminders=base+'/reminders';
  const email='member@example.invalid';
  assert.equal((await call(reminders,{mode:'subscribe',email},bo)).body.reminders,'pending');
  assert.equal(emails.length,1);
  const code=emails[0].text.match(/\b\d{6}\b/)[0];
  assert.equal((await call(reminders,{mode:'confirm',code:'invalid'},bo)).status,400);
  assert.equal((await call(reminders,{mode:'confirm',code},bo)).body.reminders,'on');
  assert.equal((await call(base+'/review',{optionId:opt,choice:'firm',note:'private reason'},bo)).body.noMatch,false);
  assert.equal(emails.length,1);
  const mismatch=await call(base+'/review',{optionId:opt,choice:'works'},ada);
  assert.equal(mismatch.body.noMatch,true);
  const found=await call(base+'/alternatives',search,bo);
  assert.deepEqual(found.body.places,[{title:'Community Sports Center',address:'10 Main St',price:'$'}]);
  assert.deepEqual((await call(base+'/alternatives',search,ada)).body,found.body);
  assert.equal(calls.filter(p=>p.endsWith('/places-search')).length,1);
  assert.ok(!JSON.stringify(mismatch).includes(email));
  await Promise.all(env.tasks);
  assert.equal(emails.length,2);
  assert.equal(emails[1].to,email);
  assert.ok(!emails[1].text.includes('private reason'));
  await call(base,undefined,bo);
  await Promise.all(env.tasks);
  assert.equal(emails.length,2);
  assert.equal((await call(reminders,{mode:'off'},bo)).body.reminders,'off');
});

test('calendar export respects the daily time window, time zone and iCalendar escaping',()=>{
  const zone='America/New_York';
  const option={id:'option-1',title:'Soccer, then lunch',where:'Field; A',timeMode:'range',flexTime:true,
    startsAt:'2027-03-13T19:00:00.000Z',endsAt:'2027-03-15T21:00:00.000Z',timeZone:zone};
  const start=calendarStart(option,'2027-03-14T15:00',zone);
  assert.equal(start.toISOString(),'2027-03-14T19:00:00.000Z');
  assert.throws(()=>calendarStart(option,'2027-03-14T09:00',zone));
  assert.throws(()=>calendarStart(option,'2027-03-16T15:00',zone));
  const text=calendarFile(option,start,'https://almost.example/?room=example',3);
  assert.ok(text.includes('DTSTART:20270314T190000Z'));
  assert.ok(text.includes('SUMMARY:Soccer\\, then lunch'));
  assert.ok(text.includes('LOCATION:Field\\; A'));
  assert.ok(text.split('\r\n').every(line=>Buffer.byteLength(line)<=75));
});

test('dates and daily start times can vary independently', () => {
  for(const [flexDate,flexTime,endsAt] of [
    [false,false,''],[true,false,'2027-03-04T14:00:00.000Z'],
    [false,true,'2027-03-02T17:00:00.000Z'],[true,true,'2027-03-04T17:00:00.000Z'],
  ]){
    const input={title:'Soccer',name:'Alex',firstOption:true,flexDate,flexTime,timeZone:'UTC',
      startsAt:'2027-03-02T14:00:00.000Z',endsAt,timeMode:flexDate||flexTime?'range':'fixed'};
    const [option]=createRoom('test','member',input).options;
    assert.equal(option.flexDate,flexDate);
    assert.equal(option.flexTime,flexTime);
    assert.equal(option.when.includes('Any date'),flexDate);
    assert.equal(option.when.includes('17:00'),flexTime);
  }
});

test('independent sessions protect reviews, enforce adjustments, and consent to the same revision', async () => {
  const env = environment();
  const request = async (path, body, cookie, origin = 'https://planner.example') => {
    const response = await app.fetch(new Request('https://planner.example' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Origin: origin, 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), env);
    const result = await response.json();
    return { status: response.status, body: result, cookie: response.headers.get('Set-Cookie') };
  };
  const created = await request('/api/rooms', { title: 'Dinner together', name: 'Ada' });
  assert.equal(created.status, 200);
  assert.match(created.cookie, /HttpOnly; Secure; SameSite=Strict/);
  const path = '/api/rooms/' + created.body.id;
  const a = created.cookie.split(';')[0];
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path + '/options', { title: 'Cross-site' }, a, 'https://elsewhere.example')).status, 403);
  const joined = await request(path + '/join', { name: 'Bo' });
  const b = joined.cookie.split(';')[0];
  assert.equal((await request(path + '/join', { name: 'Bo' }, b)).body.memberCount, 2);
  const first = await request(path + '/options', { title: 'Noodle bar', cost: '$18' }, a);
  const optionId = first.body.options[0].id;

  const review = (identity, choice, extra) => request(path + '/review', { optionId, choice, ...extra }, identity);
  await review(a, 'flex', { note: 'Private budget detail', flexArea: 'cost', preferred: '$14' });
  await review(b, 'firm', { note: 'Private hard boundary' });
  const observed = await request(path, undefined, a);
  assert.equal(observed.body.suggestion, null);
  assert.ok(!JSON.stringify(observed.body).includes('Private hard boundary'));
  assert.deepEqual(observed.body.members, [{ name: 'Ada' }, { name: 'Bo' }]);
  const otherView = await review(b, 'works');
  assert.ok(!JSON.stringify(otherView.body).includes('Private budget detail'));
  assert.equal(otherView.body.suggestion.ready, false);
  const agree = (identity, revision, agree = true) => request(path + '/agree', { optionId, revision, agree }, identity);
  assert.equal((await agree(b, otherView.body.revision)).status, 409);
  await request(path + '/adjust', { optionId, allow: false }, a);
  assert.equal((await request(path, undefined, b)).body.suggestion, null);
  await review(a, 'flex', { note: 'New private note', flexArea: 'cost', preferred: '$14' });
  assert.equal((await request(path, undefined, a)).body.suggestion, null);
  await review(a, 'works');
  await review(a, 'flex', { flexArea: 'cost', preferred: '$16' });
  const ready = await request(path + '/adjust', { optionId, allow: true }, a);
  assert.equal(ready.body.suggestion.ready, true);
  assert.equal(ready.body.suggestion.agreements, 0);
  assert.equal((await agree(a, ready.body.revision)).body.suggestion.confirmed, false);
  assert.equal((await agree(a, ready.body.revision)).body.suggestion.agreements, 1);
  assert.equal((await agree(b, ready.body.revision)).body.suggestion.confirmed, true);

  const third = await request(path + '/join', { name: 'Casey' });
  assert.equal(third.body.suggestion, null);
  assert.equal((await agree(a, ready.body.revision)).status, 409);
  assert.deepEqual((await request(path + '/leave', {}, third.cookie.split(';')[0])).body, { left: true });
  const after = await request(path, undefined, a);
  assert.equal(after.body.suggestion.agreements, 0);
  await Promise.all([agree(a, after.body.revision), agree(b, after.body.revision)]);
  assert.equal((await request(path, undefined, a)).body.suggestion.confirmed, true);
  assert.equal((await request(path + '/live')).status, 426);
  for (const legacy of ['/api/items', '/api/debug/records', '/ws/app:demo', '/internal/records']) {
    assert.equal((await request(legacy)).status, 404);
  }
});

test('ranks comparable time or cost adjustments and respects firm limits', () => {
  for (const [flexArea, attribute, far, near, preferred] of [
    ['cost', 'cost', '$40', '$22', '$20'],
    ['time', 'when', 'Sunday at 5:00 PM', 'Sunday at 7:15 PM', '7 PM'],
  ]) {
    const room = createRoom('room', 'a', { title: 'Dinner', name: 'Ada' });
    joinRoom(room, 'b', { name: 'Bo' });
    for (const value of [far, near]) {
      mutateRoom(room, 'a', 'options', { title: 'Option ' + value, [attribute]: value });
      const optionId = room.options.at(-1).id;
      mutateRoom(room, 'a', 'review', { choice: 'flex', preferred, flexArea, optionId });
      mutateRoom(room, 'b', 'review', { choice: 'works', optionId });
    }
    const [first, second] = room.options;
    assert.equal(snapshot(room, 'a').suggestion.optionId, second.id);
    mutateRoom(room, 'b', 'review', { choice: 'firm', optionId: second.id });
    assert.equal(snapshot(room, 'a').suggestion.optionId, first.id);
  }
});
