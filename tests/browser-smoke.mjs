import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const base = new URL(process.argv[2]);
const images = process.env.SMOKE_SCREENSHOTS;
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROME_PATH && { executablePath: process.env.CHROME_PATH }),
});
const desktop = await browser.newContext({ locale:'zh-CN', viewport: { width: 1440, height: 1000 } });
const mobile = await browser.newContext({
  viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1,
});
const host = await desktop.newPage();
const guest = await mobile.newPage();
const errors = [];
const privateNote = 'Example private preference ' + Date.now();
const privacyReads = [];
const leaked = [];
let smokeRoom;
let hostChangeEvents = 0;
function checkPrivacy(body) {
  if (String(body).includes(privateNote)) leaked.push('Received another participant’s private note');
}
host.on('response', response => {
  if (!response.url().startsWith(base.origin + '/api/') ||
      !response.headers()['content-type']?.includes('application/json')) return;
  privacyReads.push(response.text().then(checkPrivacy).catch(() => {}));
});
host.on('websocket', socket => socket.on('framereceived', event => {
  checkPrivacy(event.payload);
  if (String(event.payload) === 'changed') hostChangeEvents++;
}));
for (const page of [host, guest]) {
  page.setDefaultTimeout(15000);
  page.on('pageerror', error => errors.push(error.message));
}

async function checkLayout(page) {
  await page.evaluate(() => document.fonts.ready);
  const result = await page.evaluate(() => ({
    documentWidth: document.documentElement.scrollWidth, viewport: window.innerWidth,
    failedImages: [...document.images].filter(img => img.getBoundingClientRect().width &&
      (!img.complete || !img.naturalWidth)).map(img => new URL(img.src).pathname),
  }));
  assert.ok(result.documentWidth <= result.viewport + 1, 'Page scrolls horizontally');
  assert.deepEqual(result.failedImages, [], 'An image failed to load');
}

async function saveScreenshot(page, name) {
  if (!images) return;
  await mkdir(images, { recursive: true });
  await page.screenshot({ path: join(images, name + '.png'), fullPage: true });
}

async function checkHome(page, name) {
  const response = await page.goto(base.href, { waitUntil: 'load' });
  assert.equal(response.status(), 200);
  await page.getByRole('heading', { name: /make room for everyone/i }).waitFor();
  await page.getByRole('button', { name: 'Join an activity' }).waitFor();
  await checkLayout(page);
  await saveScreenshot(page, name);
}

const action = (page, name) => page.locator('[data-action="' + name + '"]:visible');
const form = (page, name) => page.locator('form[data-form="' + name + '"]');
const field = (dialog, name) => dialog.locator('[name="' + name + '"]');

async function submit(dialog) {
  await dialog.locator('button[type=submit]').click();
  await dialog.waitFor({ state: 'hidden' });
}

async function createRoom() {
  await action(host, 'create').first().click();
  const create = form(host, 'create');
  const title = 'Weekend planning ' + Date.now();
  await field(create, 'title').fill(title);
  await field(create,'startDate').fill('2027-03-02');
  await field(create,'startTime').fill('14:00');
  await field(create, 'name').fill('Alex');
  await submit(create);
  await host.waitForURL(url => !!url.searchParams.get('room'));
  smokeRoom = new URL(host.url()).searchParams.get('room');
  await host.getByRole('heading', { name: title, level: 1 }).waitFor();
  return host.url();
}

async function readRoom(page) {
  const { status, state } = await page.evaluate(async url => {
    const response = await fetch(url);
    return { status: response.status, state: await response.json() };
  }, '/api/rooms/' + smokeRoom);
  assert.equal(status, 200, 'Member could not read their own room');
  if (page === host) checkPrivacy(JSON.stringify(state));
  return state;
}

async function joinRoom(link) {
  await action(guest, 'join').click();
  const inviteForm = form(guest, 'join');
  await field(inviteForm, 'invite').fill(link);
  await submit(inviteForm);
  const joinRoom = form(guest, 'join-room');
  await field(joinRoom, 'name').fill('Sam');
  await submit(joinRoom);
}

async function addOption(title) {
  await host.route('**/alternatives',async route=>{
    const payload=route.request().postDataJSON();
    assert.deepEqual(payload,{term:'Picnic',area:'Pittsburgh'});
    await route.fulfill({json:{places:[{title,address:'Town square',price:''}]}});
  });
  await action(host,'find-places').click();
  const places=form(host,'places');
  await field(places,'term').fill('Picnic');
  await field(places,'area').fill('Pittsburgh');
  await places.locator('[type=submit]').click();
  await host.getByRole('button',{name:'Use this place'}).click();
  const option = form(host, 'option');
  assert.equal(await field(option,'title').inputValue(),title);
  assert.equal(await field(option,'where').inputValue(),'Town square');
  await option.getByLabel('Flexible times').check();
  await field(option,'startDate').fill('2027-03-03');
  await field(option,'startTime').fill('13:00');
  await field(option,'endTime').fill('12:00');
  assert.equal(await field(option,'endTime').evaluate(el=>el.checkValidity()),false);
  await field(option,'endTime').fill('16:30');
  assert.equal(await field(option,'endDate').isVisible(),false);
  await field(option, 'cost').fill('10');
  await submit(option);
  await guest.getByRole('heading', { name: title }).first().waitFor();
  const saved=(await readRoom(guest)).options.find(o=>o.title===title);
  assert.equal(saved.timeMode,'range');
  assert.equal(saved.flexDate,false);
  assert.equal(saved.flexTime,true);
  assert.ok(saved.endsAt>saved.startsAt);
}

async function review(page, index, choice, { note, preferred } = {}) {
  await action(page, 'review').nth(index).click();
  const reviewForm = form(page, 'review');
  const radio = reviewForm.locator('input[name=choice][value="' + choice + '"]');
  await radio.check();
  if (note) await field(reviewForm, 'note').fill(note);
  if (preferred) {
    await field(reviewForm, 'flexArea').selectOption('cost');
    await field(reviewForm, 'preferred').fill(preferred);
  }
  await submit(reviewForm);
}

async function run() {
  await Promise.all([checkHome(host, 'desktop-home'), checkHome(guest, 'mobile-home')]);
  console.log('Passed desktop and mobile home, image loading, and viewport checks.');
  // Exercise draft review without spending integration credits or creating an extra activity.
  await host.route('**/api/activity-draft', route => route.fulfill({json:{
    title:'Picnic from draft', when:'Saturday', where:'Lake entrance', city:'Shanghai', cost:'¥20', outdoor:true,
  }}));
  await host.locator('#idea').fill('Saturday picnic in Shanghai');
  await host.locator('#idea-form button').click();
  const draftForm = form(host,'create');
  assert.equal(await field(draftForm,'title').inputValue(),'Picnic from draft');
  assert.equal(await field(draftForm,'city').inputValue(),'Shanghai');
  await field(draftForm,'city').fill('Pitt PA');
  const pittsburgh=host.getByRole('option',{name:'Pittsburgh, Pennsylvania, United States',exact:true});
  await pittsburgh.waitFor();
  await field(draftForm,'city').press('ArrowDown');
  await field(draftForm,'city').press('Enter');
  assert.equal(await field(draftForm,'city').inputValue(),'Pittsburgh, Pennsylvania, United States');
  assert.equal(await field(draftForm,'city').getAttribute('data-forecast-query'),'Pittsburgh,PA,US');
  await draftForm.getByRole('button',{name:'Choose date',exact:true}).click();
  await draftForm.getByText('Sun',{exact:true}).waitFor();
  await draftForm.getByRole('button',{name:'Next month'}).click();
  await draftForm.locator('[data-date]').first().click();
  assert.match(await field(draftForm,'startDate').inputValue(),/^\d{4}-\d{2}-\d{2}$/);
  assert.equal(await field(draftForm,'endTime').isVisible(),false);
  await draftForm.getByLabel('Flexible dates').check();
  assert.equal(await field(draftForm,'endDate').isVisible(),true);
  assert.equal(await field(draftForm,'endTime').isVisible(),false);
  await draftForm.getByLabel('Flexible times').check();
  assert.equal(await field(draftForm,'endTime').isVisible(),true);
  await draftForm.getByLabel('Flexible dates').uncheck();
  assert.equal(await field(draftForm,'endDate').isVisible(),false);
  await field(draftForm,'title').fill('My edited picnic');
  await field(draftForm,'outdoor').uncheck();
  assert.equal(await field(draftForm,'city').isVisible(),false);
  assert.equal(await field(draftForm,'startDate').isVisible(),true);
  await action(host,'close').first().click();
  assert.equal(new URL(host.url()).searchParams.get('room'),null);
  console.log('Passed editable AI draft and outdoor fields using a simulated response.');
  const roomUrl = await createRoom();
  await action(host, 'invite').first().click();
  assert.equal(await host.locator('#invite-url').inputValue(), roomUrl);
  await action(host, 'close').first().click();
  await joinRoom(roomUrl);
  await host.getByText('2 participants', { exact: true }).waitFor();
  console.log('Passed independent creation and joining.');
  assert.equal((await readRoom(host)).options.length, 1, 'Creating an activity includes its first option');
  await review(host, 0, 'works');
  await review(guest, 0, 'firm', { note: privateNote });
  await host.locator('section[data-state=waiting]').waitFor();
  assert.equal((await readRoom(host)).suggestion, null, 'A firm limit should exclude this option');
  assert.equal(await action(host, 'agree').count(), 0);
  assert.equal(await action(guest, 'allow').count(), 0);
  await addOption('Picnic at the square');
  await review(host, 1, 'works');
  await review(guest, 1, 'flex', { note: privateNote, preferred: '8' });
  await host.locator('section[data-state=suggested]').waitFor();
  await action(guest, 'decline').click();
  await action(guest, 'allow').waitFor({ state: 'hidden' });
  assert.equal((await readRoom(host)).suggestion, null, 'Declining should remove the proposed adjustment');
  assert.equal(await action(host, 'agree').count(), 0);
  // The same person can later change their own preferred detail and reconsider.
  await review(guest, 1, 'flex', { note: privateNote, preferred: '9' });
  await action(guest, 'allow').click();
  await action(host, 'agree').waitFor();
  await action(guest, 'agree').waitFor();
  console.log('Passed firm limit, voluntary decline, and private adjustment.');
  await action(host, 'agree').click();
  await action(host, 'withdraw').waitFor();
  assert.equal((await readRoom(guest)).suggestion.confirmed, false, 'A single vote finalized the plan');
  await action(guest, 'agree').click();
  await action(guest, 'withdraw').waitFor();
  await Promise.all([host, guest].map(page => page.locator('section[data-state=agreed]').waitFor()));
  assert.equal((await readRoom(host)).suggestion.confirmed, true, 'Both votes should finalize the plan');
  await action(host,'calendar').click();
  const exportForm=form(host,'calendar');
  await field(exportForm,'personalTime').fill('15:00');
  const received=host.waitForEvent('download');
  await exportForm.locator('[type=submit]').click();
  const download=await received;
  assert.equal(download.suggestedFilename(),'almost-activity.ics');
  const calendar=await readFile(await download.path(),'utf8');
  assert.ok(calendar.includes('SUMMARY:Picnic at the square') && calendar.includes('LOCATION:Town square'));
  assert.ok(calendar.includes('DTSTART:') && !calendar.includes(privateNote));
  console.log('Passed alternative search with a fixture, place selection, and real calendar download.');
  await checkLayout(guest);
  await checkLayout(host);
  await Promise.all([saveScreenshot(host, 'desktop-agreement'), saveScreenshot(guest, 'mobile-agreement')]);
  await Promise.all(privacyReads);
  assert.ok(Object.values((await readRoom(guest)).myReviews).some(r => r.note === privateNote));
  assert.ok(hostChangeEvents >= 2, 'The host did not receive live change notifications');
  assert.deepEqual(leaked, []);
  assert.ok(!(await host.locator('body').innerText()).includes(privateNote));
  assert.deepEqual(errors, []);
  console.log('Passed explicit agreement, participant privacy, and browser error checks.');
  await action(guest, 'withdraw').click();
  await action(guest, 'agree').waitFor();
  await host.locator('section[data-state=ready]').waitFor();
  assert.equal((await readRoom(host)).suggestion.confirmed, false, 'Withdrawing should reopen the plan');
  assert.equal(await action(host,'calendar').count(),0);
}

try {
  await run();
} finally {
  if (smokeRoom) {
    const leave = new URL('/api/rooms/' + smokeRoom + '/leave', base).href;
    for (const page of [guest, host]) await page.evaluate(url => fetch(url, {
      method:'POST', headers:{'Content-Type':'application/json'}, body:'{}',
    }).then(response=>response.status), leave.href).catch(() => {});
  }
  await browser.close();
}
