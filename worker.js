import { Hono, RecordRoom, tool, jsonSchema, registerAgentToolTransports } from './deepspace-agent.js';
import { schemas } from './schemas.js';
import { createRoom, joinRoom, mutateRoom, requireMember, snapshot, reminderRecipients, PlannerError } from './planner-model.js';
import { integrationTask } from './integrations.js';

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const roomRoute = new RegExp('^/api/rooms/(' + uuid + ')(?:/(join|options|review|adjust|agree|leave|live|weather|reminders|alternatives))?$');
const internalRoute = new RegExp('^/room/(' + uuid + ')/(create|join|view|options|review|adjust|agree|leave|live|weather|reminders|alternatives)$');
const contentLimit = 8192;

function json(body, status = 200, extra = {}) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie', ...extra } });
}

function errorResponse(error) {
  if (error instanceof PlannerError) return json({ error: error.message }, error.status);
  return json({ error: 'The room could not be loaded. Please try again.' }, 500);
}

function randomSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function fingerprint(secret) {
  if (!secret) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function cookieName(id) {
  return '__Host-build-almost-' + id;
}

function readSecret(request, id) {
  const prefix = cookieName(id) + '=';
  const cookie = (request.headers.get('Cookie') || '').split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
  const secret = cookie?.slice(prefix.length);
  return secret && /^[a-f0-9]{64}$/.test(secret) ? secret : null;
}

function sessionCookie(id, secret) {
  return `${cookieName(id)}=${secret || ''}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${secret ? 15552000 : 0}`;
}

async function readInput(request) {
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new PlannerError(415, 'Send this request as JSON.');
  }
  if (!request.body || Number(request.headers.get('Content-Length')) > contentLimit) {
    throw new PlannerError(400, 'The request is empty or too large.');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > contentLimit) {
      await reader.cancel();
      throw new PlannerError(413, 'This request is too large.');
    }
    text += decoder.decode(value, { stream: true });
  }
  let input;
  try { input = JSON.parse(text + decoder.decode()); } catch { /* handled below */ }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new PlannerError(400, 'Send a JSON object.');
  return input;
}

const memberRow = key => 'member:' + key;

async function broker(env, kind, data) {
  const target = env.BOARD.get(env.BOARD.idFromName('almost:integrations'));
  const response = await target.fetch(new Request('https://almost.internal/service/' + kind, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  }));
  const result = await response.json();
  if (!response.ok) throw new PlannerError(response.status, result.error);
  return result;
}

async function loadRoom(tx) {
  const meta = await tx.get('room');
  if (!meta) return null;
  const { keys, ...room } = meta;
  const rows = keys.length ? await tx.get(keys.map(memberRow)) : new Map();
  return { ...room, members: keys.map(key => rows.get(memberRow(key))) };
}

async function saveRoom(tx, room, key) {
  const { members, ...meta } = room;
  const updated = members.find(member => member.key === key);
  if (!members.length) {
    await tx.delete('room');
  } else {
    await tx.put('room', { ...meta, keys: members.map(member => member.key) });
  }
  if (updated) await tx.put(memberRow(key), updated);
  else await tx.delete(memberRow(key));
}

// The private record for a participant is read and written only inside their room object.
// The raw RecordRoom read/query and agent tools have no route to this storage.
export class Board extends RecordRoom {
  constructor(ctx, env) {
    super(ctx, env, schemas, { ownerUserId: env.OWNER_USER_ID });
    this.services = env;
  }

  async fetch(request) {
    try {
      const url = new URL(request.url);
      const service = /^\/service\/(draft|forecast|email|places)$/.exec(url.pathname);
      if (service) return json(await integrationTask(this.services, this.state.storage, service[1], await readInput(request)));
      const match = internalRoute.exec(url.pathname);
      if (!match) throw new PlannerError(404, 'Room not found.');
      const [, id, action] = match;
      const presentedKey = await fingerprint(readSecret(request, id));
      if (action === 'live') {
        if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
          throw new PlannerError(426, 'Open a WebSocket to receive room updates.');
        }
        if (!presentedKey || !await this.state.storage.get(memberRow(presentedKey))) {
          throw new PlannerError(401, 'Join this room to receive updates.');
        }
        const pair = new WebSocketPair();
        this.state.acceptWebSocket(pair[1], [presentedKey]);
        pair[1].send('changed');
        return new Response(null, { status: 101, webSocket: pair[0] });
      }
      const input = action === 'view' ? {} : await readInput(request);
      if (action === 'reminders') return await this.reminderSettings(id, presentedKey, input);
      if (action === 'alternatives') {
        await this.state.storage.transaction(async tx => {
          const room = await loadRoom(tx);
          if (!room) throw new PlannerError(404, 'Activity not found.');
          if (!snapshot(room, presentedKey).noMatch) throw new PlannerError(409, 'The activity has changed. Review the current options.');
        });
        return json(await broker(this.services, 'places', {
          term: input.term, area: input.area, roomId: id,
        }));
      }
      if (action === 'weather') {
        const option = await this.state.storage.transaction(async tx => {
          const room = await loadRoom(tx);
          if (!room) throw new PlannerError(404, 'Activity not found.');
          requireMember(room, presentedKey);
          return room.options.find(o => o.id === input.optionId);
        });
        if (!option?.outdoor) throw new PlannerError(400, 'Select an outdoor option.');
        return json(await broker(this.services, 'forecast', {city: option.cityQuery || option.city, startsAt: option.startsAt}));
      }
      const secret = action === 'join' || action === 'create' ? randomSecret() : null;
      const newKey = await fingerprint(secret);

      const result = await this.state.storage.transaction(async tx => {
        let room = await loadRoom(tx);
        if (action === 'create') {
          if (room) throw new PlannerError(409, 'Please try creating the room again.');
          room = createRoom(id, newKey, input);
          await saveRoom(tx, room, newKey);
          return { body: snapshot(room, newKey), cookie: sessionCookie(id, secret) };
        }
        if (!room) throw new PlannerError(404, 'This room could not be found. Check your invite link.');
        if (action === 'join') {
          if (room.members.some(member => member.key === presentedKey)) return { body: snapshot(room, presentedKey) };
          joinRoom(room, newKey, input);
          await saveRoom(tx, room, newKey);
          return { body: snapshot(room, newKey), cookie: sessionCookie(id, secret), all: true };
        }
        requireMember(room, presentedKey);
        if (action === 'view') return { body: snapshot(room, presentedKey), mail: await this.reserveReminders(tx, room) };
        const oldRevision = room.revision;
        const oldVotes = room.agreements.length;
        const noMatchBefore = snapshot(room, presentedKey).noMatch;
        mutateRoom(room, presentedKey, action, input);
        await saveRoom(tx, room, presentedKey);
        if (action === 'leave') return { body: { left: true }, cookie: sessionCookie(id, null), all: true };
        const body = snapshot(room, presentedKey);
        const all = oldRevision !== room.revision || oldVotes !== room.agreements.length ||
          action === 'options' || body.noMatch !== noMatchBefore;
        const mail = await this.reserveReminders(tx, room);
        return { body, all, mail };
      });
      if (result.mail?.length) {
        const link = new URL('/', url.origin);
        link.searchParams.set('room', id);
        const delivery = Promise.allSettled(result.mail.map(task => this.deliverReminder(task, link.href)));
        this.state.waitUntil(delivery);
      }
      if (action === 'leave') {
        for (const socket of this.state.getWebSockets(presentedKey)) socket.close(1000, 'Left room');
      }
      if (typeof result.all === 'boolean') {
        const sockets = result.all ? this.state.getWebSockets() : this.state.getWebSockets(presentedKey);
        for (const socket of sockets) {
          try { socket.send('changed'); } catch { /* a disconnected client will refetch on return */ }
        }
      }
      return json(result.body, 200, result.cookie ? { 'Set-Cookie': result.cookie } : {});
    } catch (error) {
      return errorResponse(error);
    }
  }

  async reserveReminders(tx, room) {
    const send = [];
    const day = Math.floor(Date.now() / 86400000);
    for (const member of reminderRecipients(room)) {
      const slot = 'notified:' + member.key;
      const marked = await tx.get(slot);
      const round = room.options.map(o => o.id).join(',');
      if (marked?.sent && (marked.round === round || marked.day === day)) continue;
      if (marked?.retryAfter > Date.now()) continue;
      const job = crypto.randomUUID();
      await tx.put(slot, { job, round, day, retryAfter: Date.now() + 3600000 });
      send.push({slot, job, key: member.key, address: member.alerts.address});
    }
    return send;
  }

  async deliverReminder(task, link) {
    const member = await this.state.storage.get(memberRow(task.key));
    if (!member?.alerts?.verified || member.alerts.address !== task.address) return;
    await broker(this.services, 'email', { purpose: 'mismatch', address: task.address, link });
    await this.state.storage.transaction(async tx => {
      const marked = await tx.get(task.slot);
      if (marked?.job === task.job) await tx.put(task.slot, { ...marked, sent: true, retryAfter: 0 });
    });
  }

  async reminderSettings(id, key, input) {
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
    const address = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
    if (input.mode === 'subscribe' && (address.length > 254 || !/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(address))) {
      throw new PlannerError(400, 'Enter your email address.');
    }
    const digest = await fingerprint(key + ':' + (input.mode === 'subscribe' ? code : input.code));
    const result = await this.state.storage.transaction(async tx => {
      const room = await loadRoom(tx);
      if (!room) throw new PlannerError(404, 'Activity not found.');
      const member = requireMember(room, key);
      if (input.mode === 'off') delete member.alerts;
      else if (input.mode === 'subscribe') {
        if (member.alerts?.sentAt > Date.now() - 60000) throw new PlannerError(429, 'Wait one minute before requesting another code.');
        member.alerts = { address, digest, sentAt: Date.now(), attempts: 0 };
      } else if (input.mode === 'confirm') {
        const pending = member.alerts;
        if (!pending?.digest || pending.sentAt < Date.now() - 600000 || pending.attempts >= 5) throw new PlannerError(400, 'Please request a new code.');
        if (pending.digest !== digest) {
          pending.attempts++;
          await saveRoom(tx, room, key);
          return { error: 'Check your six-digit code.' };
        }
        member.alerts = { address: pending.address, verified: true };
      } else throw new PlannerError(400, 'Unknown reminder setting.');
      await saveRoom(tx, room, key);
      return { body: snapshot(room, key) };
    });
    if (result.error) throw new PlannerError(400, result.error);
    if (input.mode === 'subscribe') {
      try { await broker(this.services, 'email', {purpose:'verify', address, code}); }
      catch (error) {
        await this.state.storage.transaction(async tx => {
          const member = await tx.get(memberRow(key));
          if (member?.alerts?.digest === digest) { delete member.alerts; await tx.put(memberRow(key), member); }
        });
        throw error;
      }
    }
    return json(result.body);
  }

  webSocketMessage(socket) {
    socket.close(1008, 'Use the room form to make changes.');
  }
}

async function handle(request, env) {
  const url = new URL(request.url);
  if (url.pathname === '/api/activity-draft') {
    if (request.method !== 'POST') return json({error:'Use POST.'}, 405);
    if (request.headers.get('Origin') !== url.origin) return json({error:'Open Almost to draft your activity.'}, 403);
    const input = await readInput(request);
    const source = await fingerprint(request.headers.get('CF-Connecting-IP') || 'local');
    return json(await broker(env, 'draft', { text: input.text, source }));
  }
  const create = url.pathname === '/api/rooms';
  const match = roomRoute.exec(url.pathname);
  if (create || match) {
    const id = create ? crypto.randomUUID() : match[1];
    const action = create ? 'create' : match[2] || 'view';
    const expectedMethod = action === 'view' || action === 'live' ? 'GET' : 'POST';
    if (request.method !== expectedMethod) return json({ error: 'Method not allowed.' }, 405, { Allow: expectedMethod });
    const origin = request.headers.get('Origin');
    if ((origin && origin !== url.origin) || request.headers.get('Sec-Fetch-Site') === 'cross-site') {
      return json({ error: 'Open the room in Almost to continue.' }, 403);
    }
    const board = env.BOARD.get(env.BOARD.idFromName('planner:' + id));
    const internal = new URL('/room/' + id + '/' + action, url);
    return board.fetch(new Request(internal, request));
  }
  if (/^\/(api|ws|internal|room|_cache|_deepspace)(?:\/|$)/.test(url.pathname)) return json({ error: 'Not found.' }, 404);
  const response = await env.ASSETS.fetch(request);
  const secured = new Response(response.body, response);
  secured.headers.set('Referrer-Policy', 'no-referrer');
  secured.headers.set('X-Content-Type-Options', 'nosniff');
  secured.headers.set('X-Frame-Options', 'DENY');
  return secured;
}

const app = new Hono();
registerAgentToolTransports(app, {
  basePath: '/_deepspace/agent',
  describe: env => ({ id: env.DEEPSPACE_APP_ID, name: 'Almost' }),
  resolveTools: async () => ({
    planner_guide: tool({
      description: 'Read how private planning, voluntary adjustments and group agreement work.',
      inputSchema: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }),
      execute: async () => ({
        steps: ['Create a room and share its invitation with your friends.',
          'Add activity options. Each person privately marks how each option fits.',
          'A firm limit rules out the option. A flexible preference needs a voluntary adjustment.',
          'Each participant gives final agreement on the same suggested option.'],
      }),
    }),
  }),
});
app.all('*', c => handle(c.req.raw, c.env));
app.onError(error => errorResponse(error));
export default app;
