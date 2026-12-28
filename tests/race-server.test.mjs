// The race room, its connections and the web server that both players load the game from.
import test from 'node:test';
import assert from 'node:assert/strict';
import { connect as open } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Room } from '../server/room.mjs';
import { Tunnel } from '../server/tunnel.mjs';
import { createWebServer, homeAddresses, publicFile } from '../server/web.mjs';
import {
  COUNTDOWN, LENGTHS, MAX_RIDERS, REPORT_LENGTH, RETURN, SHOTS, STARTING, clockText, flightOf, laneOf, ordinal, pickupsOf, tidyName,
} from '../examples/tallgrass/race/rules.js';

// ---- The room, without a network ----

/** A room with a clock that the test turns, and riders that remember what they were told. */
function setup() {
  const world = { t: 1000 }, room = new Room({ now: () => world.t, seed: () => 42 });
  const come = (name, { local = false, key } = {}) => {
    const link = {
      heard: [], ended: null,
      send(text) { this.heard.push(JSON.parse(text)); },
      close(code) { if (this.ended === null) { this.ended = code; this.onClose(code); } },
    };
    room.connect(link, { local });
    link.say = (m) => link.onMessage(typeof m === 'string' ? m : JSON.stringify(m));
    link.last = (t) => link.heard.findLast((m) => m.t === t);
    if (name !== undefined) link.say({ t: 'join', name, key });
    return link;
  };
  const wait = (ms) => { for (let i = 0; i < ms; i += 250) { world.t += 250; room.tick(); } };
  const start = (...riders) => { for (const r of riders) r.say({ t: 'ready', on: true }); wait(STARTING); };
  return { room, come, wait, start };
}
const report = (far) => { const s = Array(REPORT_LENGTH).fill(0); s[REPORT_LENGTH - 1] = far; return s; };

/** Two riders, waiting for the start signal. */
function pair() {
  const s = setup(), a = s.come('Ana', { local: true }), b = s.come('Ben');
  s.start(a, b);
  for (const r of [a, b]) r.say({ t: 'loaded', race: 1 });
  return { ...s, a, b };
}

test('two riders race: same land, one start, times and places', () => {
  const { room, a, b, wait } = pair(), race = b.last('race');
  assert.equal(race.seed, 42);
  assert.equal(race.length, LENGTHS.medium);
  assert.equal(race.at, 1000 + STARTING + COUNTDOWN);
  assert.deepEqual(race, a.last('race'));
  assert.deepEqual(race.entries.map((e) => e.lane), [-1.25, 1.25]);
  assert.equal(new Set(race.entries.map((e) => e.color)).size, 2);

  wait(COUNTDOWN + 60_000);
  a.say({ t: 'at', race: 1, s: report(700) });
  assert.deepEqual(b.last('at'), { t: 'at', id: 1, race: 1, s: report(700) });
  assert.equal(a.last('at'), undefined, 'nobody hears about themselves');

  b.say({ t: 'finish', race: 1, time: 59.8 });
  assert.equal(a.last('race').entries[1].time, 59.8);
  assert.equal(room.phase, 'racing');
  wait(3000);
  a.say({ t: 'finish', race: 1, time: 62.4 });
  assert.equal(room.phase, 'lobby');
  assert.deepEqual(a.last('room').results.map((r) => [r.name, r.time]), [['Ben', 59.8], ['Ana', 62.4]]);
});

test('the race starts only when everyone has built the land, but does not wait forever', () => {
  const { room, come, start } = setup(), a = come('Ana'), b = come('Ben');
  start(a, b);
  a.say({ t: 'loaded', race: 1 });
  assert.equal(room.phase, 'loading');
  b.say({ t: 'loaded', race: 1 });
  assert.equal(room.phase, 'racing');

  const s = setup(), c = s.come('Cleo');
  s.start(c, s.come('Dan'));
  c.say({ t: 'loaded', race: 1 });
  s.wait(20_000);
  assert.equal(s.room.phase, 'loading');
  s.wait(6000);
  assert.equal(s.room.phase, 'racing');
});

test('a broken connection can come back into the race, a closed page leaves it', () => {
  const { room, come, wait, a, b } = pair(), { key, id } = b.last('welcome');
  wait(10_000);
  b.close(1006);
  assert.equal(a.last('room').riders[1].here, false);
  wait(10_000);
  const again = come('Ben', { key });
  assert.equal(again.last('welcome').id, id);
  assert.equal(again.last('race').number, 1);
  again.say({ t: 'finish', race: 1, time: 9 });
  assert.equal(a.last('race').entries[1].time, 9, 'finished while the connection was gone');

  a.close(1006);
  assert.equal(room.phase, 'racing');
  wait(16_000);
  assert.equal(room.phase, 'lobby');
  assert.equal(room.riders.size, 1);
  assert.deepEqual(again.last('room').results.map((r) => r.time), [9, null]);

  again.close(1001);
  assert.equal(room.riders.size, 0);
  assert.equal(room.results, null);
});

test('a second connection with the same key takes over, and the old one is not heard any more', () => {
  const { room, come, b } = pair(), again = come('Ben', { key: b.last('welcome').key });
  assert.equal(b.ended, 4001);
  assert.equal(room.riders.size, 2);
  b.say({ t: 'quit', race: 1 });
  assert.equal(room.race.entries.get(2).out, false);
  assert.equal(again.last('welcome').id, 2);
});

test('the race ends a while after the first finish, and the rest are ranked by how far they got', () => {
  const { room, come, wait, start } = setup(), riders = ['Ana', 'Ben', 'Cleo'].map((n) => come(n));
  start(...riders);
  for (const r of riders) r.say({ t: 'loaded', race: 1 });
  wait(COUNTDOWN + 50_000);
  riders[0].say({ t: 'at', race: 1, s: report(300) });
  riders[1].say({ t: 'at', race: 1, s: report(900) });
  riders[2].say({ t: 'finish', race: 1, time: 50 });
  wait(58_000);
  assert.equal(room.phase, 'racing');
  wait(4000);
  assert.deepEqual(riders[0].last('room').results.map((r) => r.name), ['Cleo', 'Ben', 'Ana']);
});

test('nobody can finish in the future, before the start, or long ago', () => {
  const { room, a, b, wait } = pair();
  a.say({ t: 'finish', race: 1, time: 0.5 });
  assert.equal(room.race.entries.get(1).time, null);
  wait(COUNTDOWN + 60_000);
  for (const time of ['1', null, undefined, {}]) a.say({ t: 'finish', race: 1, time });
  assert.equal(room.race.entries.get(1).time, null);
  a.say({ t: 'finish', race: 1, time: 1 });
  assert.equal(room.race.entries.get(1).time, 44);
  b.say({ t: 'finish', race: 7, time: 60 });
  assert.equal(room.phase, 'racing', 'meant for another race');
  b.say({ t: 'finish', race: 1, time: 500 });
  assert.equal(room.results.find((r) => r.name === 'Ben').time, 60);
});

test('on a hosted server everyone sees how to invite others', () => {
  const { room, come } = setup(), a = come('Ana'), b = come('Ben');
  assert.equal(a.last('room').hosting, undefined);
  room.setHosting({ mode: 'hosted' });
  for (const r of [a, b]) assert.equal(r.last('room').hosting.mode, 'hosted');
});

test('the race begins 5 seconds after everyone is ready, and anyone can still call it off', () => {
  const { room, come, wait } = setup(), a = come('Ana', { local: true }), b = come('Ben'), now = (r) => r.last('room');
  a.say({ t: 'ready', on: true });
  assert.deepEqual(now(b).riders.map((r) => r.ready), [true, false]);
  wait(60_000);
  assert.equal(now(b).startIn, null, 'one of two is not enough');
  b.say({ t: 'ready', on: true });
  assert.equal(now(a).startIn, 5000);
  wait(4000);
  a.say({ t: 'ready', on: false });
  assert.equal(now(b).startIn, null);
  wait(60_000);
  assert.equal(room.phase, 'lobby');
  a.say({ t: 'ready', on: true });
  wait(4750);
  assert.equal(room.phase, 'lobby');
  wait(250);
  assert.equal(room.phase, 'loading');
  a.say({ t: 'ready', on: false });
  assert.equal(room.phase, 'loading', 'too late to change their mind');

  for (const r of [a, b]) r.say({ t: 'quit', race: 1 });
  assert.equal(room.phase, 'lobby');
  assert.deepEqual(now(a).riders.map((r) => r.ready), [false, false], 'the next race needs a new yes');
  // Another length is another race.
  for (const r of [a, b]) r.say({ t: 'ready', on: true });
  b.say({ t: 'length', value: 'constructor' });
  assert.equal(now(a).startIn, 5000);
  b.say({ t: 'length', value: 'long' });
  assert.deepEqual([now(a).length, now(a).startIn, now(a).riders[0].ready], ['long', null, false]);
  // The addresses to invite others with are the host's business.
  assert.ok(now(a).hosting);
  assert.equal(now(b).hosting, undefined);
});

test('nobody can hold up the others forever, and nobody races against an empty lane', () => {
  const { room, come, wait } = setup(), a = come('Ana'), b = come('Ben'), c = come('Cleo');
  for (const r of [a, b]) r.say({ t: 'ready', on: true });
  assert.equal(c.last('room').startIn, 30_000);
  wait(20_000);
  const d = come('Dan');
  assert.equal(d.last('room').startIn, 30_000, 'whoever has just come gets the same time');
  d.close(1001);
  c.close(1006);
  assert.equal(a.last('room').startIn, 5000, 'a lost connection does not count');
  b.close(1006);
  assert.equal(a.last('room').startIn, null, 'only one left');
  const again = come('Cleo', { key: c.last('welcome').key }), back = come('Ben', { key: b.last('welcome').key });
  assert.equal(back.last('room').startIn, 30_000);
  wait(30_000);
  assert.deepEqual([...room.race.entries.values()].map((e) => e.name), ['Ana', 'Ben']);
  assert.equal(again.last('race'), undefined);
  assert.equal(again.last('room').phase, 'loading');
});

test('alone, a rider can wait for others or go right away', () => {
  const { room, come, wait } = setup(), a = come('Ana');
  a.say({ t: 'ready', on: true });
  wait(60_000);
  assert.equal(room.phase, 'lobby');
  a.say({ t: 'start' });
  assert.equal(room.phase, 'loading');
  assert.equal(room.race.entries.size, 1);
  a.say({ t: 'quit', race: 1 });
  come('Ben');
  a.say({ t: 'start' });
  assert.equal(room.phase, 'lobby', 'not over the head of someone else');
});

/** Two riders in the middle of a race, with the first weapon of each kind on the course. */
function fight() {
  const s = pair(), all = pickupsOf({ seed: 42, length: LENGTHS.medium }), of = (kind) => all.find((p) => p.kind === kind);
  const say = (r, m) => r.say({ race: 1, ...m }), stand = (r, far, x = 0) => { const a = report(far); a[1] = x; say(r, { t: 'at', s: a }); };
  s.wait(COUNTDOWN + 1000);
  for (const r of [s.a, s.b]) stand(r, of('sniper').far);
  return { ...s, say, stand, of, item: (id) => s.a.last('race').entries.find((e) => e.id === id).item };
}

test('a weapon on the course goes to the first who takes it, and comes back later', () => {
  const { a, b, say, stand, of, item, wait } = fight(), { id } = of('sniper');
  say(a, { t: 'take', id });
  assert.deepEqual(item(1), { kind: 'sniper', shots: SHOTS.sniper });
  assert.ok(b.last('race').gone[id] > 0);
  say(b, { t: 'take', id });
  assert.equal(item(2), null, 'someone else was faster');
  wait(RETURN + 250);
  stand(b, of('sniper').far + 400);
  say(b, { t: 'take', id });
  assert.equal(item(2), null, 'too far away');
  stand(b, of('sniper').far - 10);
  say(b, { t: 'take', id });
  assert.equal(item(2).kind, 'sniper');
  // Another one takes the place of the first.
  say(a, { t: 'take', id: of('bazooka').id });
  assert.deepEqual(item(1), { kind: 'bazooka', shots: 1 });
  for (const wrong of [-1, 1e9, '0', null, 'length']) say(a, { t: 'take', id: wrong });
  assert.equal(a.ended, null);
});

test('a sniper has two shots, a bazooka one, and nobody can fire what they don\u2019t have', () => {
  const { room, a, b, say, of, item, wait } = fight(), shots = () => b.heard.filter((m) => m.t === 'shot');
  say(a, { t: 'fire', kind: 'sniper', at: 2 });
  assert.equal(shots().length, 0);
  say(a, { t: 'take', id: of('sniper').id });
  say(a, { t: 'fire', kind: 'bazooka', at: 2 });
  say(a, { t: 'fire', kind: 'toString', at: 2 });
  assert.equal(shots().length, 0);
  say(a, { t: 'fire', kind: 'sniper', at: 2, to: [1, 2, 3] });
  assert.deepEqual([shots()[0].by, shots()[0].at, shots()[0].kind, shots()[0].to], [1, 2, 'sniper', [1, 2, 3]]);
  assert.equal(shots()[0].lands, room.now() + flightOf('sniper'));
  say(a, { t: 'fire', kind: 'sniper', at: 2 });
  assert.equal(shots().length, 1, 'not that fast');
  wait(1000);
  // Missed: everyone sees it, and it counts.
  say(a, { t: 'fire', kind: 'sniper', at: null, to: [1, 2, 'x'] });
  assert.deepEqual([shots()[1].at, shots()[1].to, item(1)], [null, null, null]);
  wait(1000);
  say(a, { t: 'take', id: of('bazooka').id });
  for (const at of [null, 1, 99]) say(a, { t: 'fire', kind: 'bazooka', at });
  assert.equal(item(1).shots, 1, 'a rocket needs someone to follow');
  say(a, { t: 'fire', kind: 'bazooka', at: 2 });
  assert.equal(shots()[2].kind, 'bazooka');
  assert.equal(item(1), null);
});

test('only the rider who was attacked says how it ended, once', () => {
  const { a, b, say, stand, of, wait } = fight(), hits = () => a.heard.filter((m) => m.t === 'hit');
  say(a, { t: 'fire', kind: 'sword', at: 2 });
  const { n } = b.last('shot');
  say(a, { t: 'felt', n, how: 'hit' });
  assert.equal(hits().length, 0);
  say(b, { t: 'felt', n, how: 'parried' });
  say(b, { t: 'felt', n, how: 'hit' });
  assert.deepEqual(hits().map(({ by, at, kind, how }) => [by, at, kind, how]), [[1, 2, 'sword', 'parried']]);
  stand(b, of('sniper').far, 30);
  say(a, { t: 'fire', kind: 'sword', at: 2 });
  assert.equal(b.last('shot').n, n, 'out of reach');
  stand(b, of('sniper').far, 2);
  say(a, { t: 'fire', kind: 'sword', at: 2 });
  wait(6000);
  say(b, { t: 'felt', n: n + 1, how: 'hit' });
  assert.equal(hits().length, 1, 'far too late');
});

test('whoever is through the finish neither attacks nor gets attacked', () => {
  const { a, b, say, of, item, wait } = fight();
  say(a, { t: 'take', id: of('bazooka').id });
  wait(30_000);
  say(b, { t: 'finish', time: 29 });
  say(a, { t: 'fire', kind: 'bazooka', at: 2 });
  say(b, { t: 'fire', kind: 'sword', at: 1 });
  assert.equal(a.last('shot'), undefined);
  assert.equal(item(1).shots, 1);
});

test('the weapons on a course are the same for everyone, and both kinds are always near', () => {
  for (const length of Object.values(LENGTHS)) {
    const all = pickupsOf({ seed: 4_294_967_295, length });
    assert.deepEqual(all, pickupsOf({ seed: 4_294_967_295, length }));
    assert.ok(all.every((p, i) => p.id === i && p.far > 100 && p.far < length - 40));
    for (const p of all) assert.ok(all.some((q) => q.kind !== p.kind && Math.hypot(q.far - p.far, q.side - p.side) < 20));
  }
  assert.ok(flightOf('bazooka', 10) >= 1400 && flightOf('bazooka', 5000) <= 4500);
});

test('nonsense and floods are cut off, and bad reports go no further', () => {
  const { a, b, wait, come } = pair();
  wait(COUNTDOWN + 1000);
  const long = report(1), text = report(1), huge = report(1);
  long.push(1);
  text[3] = 'x';
  huge[3] = 1e12;
  for (const s of [long, text, huge, null, 'abc', { length: REPORT_LENGTH }]) a.say({ t: 'at', race: 1, s });
  assert.equal(b.last('at'), undefined);
  a.say({ t: 'toString' });
  assert.equal(a.ended, null);
  a.say('{');
  assert.equal(a.ended, 1008);
  for (let i = 0; i < 400 && b.ended === null; i++) b.say({ t: 'ping', c: 1 });
  assert.equal(b.ended, 1008);
  const silent = come();
  wait(11_000);
  assert.equal(silent.ended, 4000);
});

test('the room has a limit, and names are tidied and told apart', () => {
  const { room, come } = setup();
  const links = Array.from({ length: MAX_RIDERS }, () => come('  Zo\u0000\u202e\n  e  '));
  assert.deepEqual([...room.riders.values()].slice(0, 3).map((r) => r.name), ['Zo e', 'Zo e 2', 'Zo e 3']);
  assert.equal(new Set([...room.riders.values()].map((r) => r.color)).size, MAX_RIDERS);
  const late = come('Late');
  assert.match(late.last('no').why, /full/);
  assert.equal(late.ended, 4002);
  links[0].close(1000);
  assert.equal(come('Late').ended, null);
  assert.equal(tidyName(''), 'Rider');
  assert.equal(tidyName({}), '[object Object]');
  assert.equal([...tidyName('🏂'.repeat(40))].length, 16);
});

test('times, places and lanes read well', () => {
  assert.deepEqual([0, 59.96, 67.3, 600].map(clockText), ['0:00.0', '0:59.9', '1:07.3', '10:00.0']);
  assert.deepEqual([1, 2, 3, 4, 11, 12, 21].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '21st']);
  assert.deepEqual([0, 1, 2].map((i) => laneOf(i, 3)), [-2.5, 0, 2.5]);
});

// ---- The server, over real connections that never leave this computer ----

const listen = (server) => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

/** Speaks to the server byte by byte, as no browser would. */
function raw(port, text) {
  return new Promise((done, fail) => {
    const socket = open(port, '127.0.0.1', () => socket.write(text));
    let got = Buffer.alloc(0);
    socket.on('data', (d) => { got = Buffer.concat([got, d]); });
    socket.on('close', () => done(got));
    socket.on('error', fail);
    socket.setTimeout(4000, () => socket.destroy());
  });
}
const upgrade = (origin, more = '') => `GET /race HTTP/1.1\r\nHost: localhost\r\nOrigin: ${origin}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16).toString('base64')}\r\n${more}\r\n`;
function frame(opcode, body, { last = true } = {}) {
  const b = Buffer.from(body), head = b.length < 126 ? Buffer.from([(last ? 128 : 0) | opcode, 128 | b.length]) : Buffer.from([(last ? 128 : 0) | opcode, 254, b.length >> 8, b.length & 255]);
  const mask = Buffer.from([1, 2, 3, 4]);
  return Buffer.concat([head, mask, b.map((v, i) => v ^ mask[i & 3])]);
}

test('visitors get the games and nothing else from the project folder', async () => {
  const server = createWebServer(), port = await listen(server), get = (path) => fetch(`http://127.0.0.1:${port}${path}`);
  try {
    for (const path of ['/', '/index.html', '/src/index.js', '/examples/tallgrass/main.js', '/training/', '/training/runs.json']) {
      const r = await get(path);
      assert.equal(r.status, 200, path);
      assert.ok((await r.text()).length > 100, path);
    }
    assert.ok((await get('/training')).url.endsWith('/training/'));
    for (const path of ['/.git/config', '/.git/HEAD', '/.claude/launch.json', '/package.json', '/server/room.mjs', '/tests/', '/README.md', '/src/%2e%2e/.git/config', '/src/..%5c.git%5cconfig', '/examples/%2e%2e/package.json', '/GIT~1/config', '/src/index.js::$DATA', '/src/index.js.', '/%00', '/nothing']) {
      assert.equal((await get(path)).status, 404, path);
    }
    assert.equal((await get('/%zz')).status, 400);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { method: 'POST' })).status, 405);
    // Things only a hand-made request can contain.
    for (const target of ['//', '/../.git/config', '/..\\.git\\config', 'http://x/.git/config']) {
      const answer = String(await raw(port, `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
      assert.ok(!answer.includes('repositoryformatversion'), target);
    }
    assert.equal((await get('/')).status, 200, 'still running');
  } finally { await server.shut(); }
  assert.equal(publicFile('/../src/index.js'), null);
  assert.equal(publicFile('/src/.hidden'), null);
});

test('only the game’s own pages can connect, and broken frames end the connection', async () => {
  const server = createWebServer(), port = await listen(server);
  try {
    assert.match(String(await raw(port, upgrade('http://evil.example'))), /^HTTP\/1.1 403/);
    assert.match(String(await raw(port, upgrade('null'))), /^HTTP\/1.1 403/);
    assert.match(String(await raw(port, upgrade('http://localhost').replace('/race', '/other'))), /^HTTP\/1.1 404/);
    const hello = upgrade('http://localhost'), join = JSON.stringify({ t: 'join', name: 'Ana' });
    const talk = async (...frames) => String(await raw(port, Buffer.concat([Buffer.from(hello), ...frames])));
    const goodbye = frame(8, [3, 232]);
    // In one piece, in three pieces with a ping in between, and with the frames right behind the request.
    assert.match(await talk(frame(1, join), goodbye), /"welcome"/);
    assert.match(await talk(frame(1, join.slice(0, 5), { last: false }), frame(9, 'hi'), frame(0, join.slice(5, 9), { last: false }), frame(0, join.slice(9)), goodbye), /"welcome"/);
    const code = async (...frames) => { const b = await raw(port, Buffer.concat([Buffer.from(hello), ...frames])), at = b.indexOf('\r\n\r\n') + 4; return b.readUInt16BE(b.indexOf(0x88, at) + 2); };
    assert.equal(await code(Buffer.from([0x81, 1, 65])), 1002, 'not masked');
    assert.equal(await code(frame(1, 'x'.repeat(5000))), 1009, 'too long');
    assert.equal(await code(frame(0, 'x')), 1002, 'continues nothing');
    assert.equal(await code(frame(2, 'x')), 1003, 'not text');
    assert.equal(await code(frame(1, [0xff, 0xfe])), 1007, 'not UTF-8');
    assert.equal(await code(Buffer.from([0x81, 0xff, 255, 255, 255, 255, 255, 255, 255, 255])), 1009, 'absurdly long');
    assert.equal(await code(frame(1, 'nonsense')), 1008);
    assert.equal(server.room.riders.size, 0);
  } finally { await server.shut(); }
});

test('visitors through the tunnel are not taken for the host', async () => {
  const server = createWebServer(), port = await listen(server);
  try {
    const join = frame(1, JSON.stringify({ t: 'join', name: 'Ana' })), bye = frame(8, [3, 232]);
    const as = async (host, more) => String(await raw(port, Buffer.concat([Buffer.from(upgrade(`https://${host}`, more).replace('Host: localhost', `Host: ${host}`)), join, bye])));
    assert.match(await as('localhost'), /"hosting"/);
    assert.match(await as('abc.lhr.life', 'X-Forwarded-For: 1.2.3.4\r\n'), /"welcome"/);
    assert.doesNotMatch(await as('abc.lhr.life', 'X-Forwarded-For: 1.2.3.4\r\n'), /"hosting"/);
    assert.doesNotMatch(await as('abc.lhr.life'), /"hosting"/);
    assert.doesNotMatch(await as('localhost', 'X-Forwarded-For: 1.2.3.4\r\n'), /"hosting"/);
  } finally { await server.shut(); }
});

test('the tunnel finds its address, follows a new one and starts again after a break', async () => {
  // What the service really says: a welcome, then the address with a QR code of many thousand characters behind it.
  const seen = [], program = `
    const qr = '\\x1b[7m  \\x1b[0m\\x1b[49m  \\x1b[0m'.repeat(700);
    console.error('Welcome to localhost.run! See https://localhost.run/docs/ and https://admin.localhost.run/');
    console.log('ab12cd.app.lhr.life tunneled with tls termination, https://ab12cd.app.lhr.life\\r\\ncreate an account, see https://localhost.run/docs/forever-free/\\r\\n' + qr);
    setTimeout(() => process.stdout.write('ef34.lhr.life tunneled with tls termination, https://ef34.lhr.li'), 150);
    setTimeout(() => console.log('fe\\r\\n' + qr), 300);
    setTimeout(() => process.exit(1), 450);`;
  await new Promise((done) => {
    const tunnel = new Tunnel({
      port: 1, command: process.execPath, args: ['-e', program], wait: 20,
      onChange: ({ url, problem }) => { seen.push(url ?? problem); if (seen.length === 4) { tunnel.stop(); done(); } },
    });
    tunnel.start();
  });
  assert.deepEqual(seen, ['https://ab12cd.app.lhr.life', 'https://ef34.lhr.life', 'The connection to localhost.run broke off. Trying again.', 'https://ab12cd.app.lhr.life']);

  const missing = await new Promise((done) => { new Tunnel({ port: 1, command: 'no-such-program', args: [], onChange: done }).start(); });
  assert.equal(missing.url, null);
  assert.match(missing.problem, /OpenSSH/);
  assert.ok(fileURLToPath(new URL('../server/localhost.run.keys', import.meta.url)));
});

test('the address for the same Wi-Fi is the one of the real network card', () => {
  const v4 = (address, internal = false) => [{ family: 'IPv4', address, internal }];
  const all = { 'vEthernet (WSL)': v4('172.28.0.1'), 'OpenVPN TAP-Windows6': v4('172.31.0.2'), 'Wi-Fi': [{ family: 'IPv6', address: 'fe80::1', internal: false }, ...v4('192.168.1.7')], Loopback: v4('127.0.0.1', true), Ethernet: v4('169.254.3.4') };
  assert.deepEqual(homeAddresses(all), ['192.168.1.7']);
  assert.deepEqual(homeAddresses({ 'Tailscale': v4('100.64.0.1') }), ['100.64.0.1']);
  assert.deepEqual(homeAddresses({}), []);
});
