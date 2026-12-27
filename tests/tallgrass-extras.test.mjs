// Tricks, the shop and the jukebox of the field game, without a screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGame } from '../examples/tallgrass/game.js';
import { BRANDS, Purse } from '../examples/tallgrass/shop.js';
import { Music, parseLink, searchLink } from '../examples/tallgrass/music.js';
import { TOP_SPEED, TRICKS } from '../examples/tallgrass/tricks.js';

const SEED = Number(process.env.SEED ?? 1);
const DT = 1 / 60;

/** A player already gliding at speed. */
function glider() {
  const g = buildGame({ scenery: false, seed: SEED });
  g.horde.spawning = false;
  g.run = (seconds, each) => { for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(i * DT); g.scene.advance(DT); } };
  g.log = [];
  g.tricks.onLanded = (e) => g.log.push(e);
  g.tricks.onBail = () => g.log.push('bail');
  g.run(0.4);
  g.hero.glide = true;
  g.hero.stick.y = 1;
  g.run(3);
  return g;
}

test('every flip can be done from a plain jump, and landing it gives speed', () => {
  for (const key of Object.keys(TRICKS)) {
    const g = glider();
    let before = 0;
    assert.ok(g.tricks.do(key));
    // Down a slope, a jump can last a while.
    for (let i = 0; i < 300 && !g.log.length; i++) { before = g.hero.speedOverGround; g.run(DT); }
    g.run(0.4);
    assert.equal(g.log.length, 1, `${key}: ${JSON.stringify(g.log)}`);
    assert.deepEqual(g.log[0].names, [TRICKS[key].name]);
    assert.ok(g.hero.speedOverGround > before + TRICKS[key].speed * 0.5, `${key}: ${before.toFixed(1)} to ${g.hero.speedOverGround.toFixed(1)} m/s`);
  }
});

test('two different flips in one jump beat one, and speed has a limit', () => {
  const gain = (keys) => {
    const g = glider();
    g.hero.body.velocity.y += 7;
    g.run(0.05);
    for (const k of keys) { g.tricks.do(k); g.run(TRICKS[k].time + 0.05); }
    g.run(2);
    assert.equal(g.log.length, 1);
    return g.log[0].gain;
  };
  const one = gain(['kickflip']), same = gain(['kickflip', 'kickflip']), two = gain(['kickflip', 'heelflip']);
  assert.ok(one < same && same < two, `${one}, ${same}, ${two}`);

  const g = glider();
  g.hero.body.velocity.scale((TOP_SPEED + 4) / g.hero.body.velocity.length());
  g.tricks.do('kickflip');
  let top = 0;
  g.run(1.2, () => { top = Math.max(top, g.hero.speedOverGround); });
  assert.ok(top < TOP_SPEED + 6, `reached ${top.toFixed(1)} m/s`);
});

test('coming down in the middle of a flip costs speed', () => {
  /** Speed just after touching down, from the same jump each time. */
  const land = (trick) => {
    const g = lateJump();
    if (trick) g.tricks.do(trick);
    while (!g.hero.grounded) g.run(DT);
    g.run(DT * 2);
    return { g, speed: g.hero.speedOverGround };
  };
  const clean = land(null), { g, speed } = land('treflip');
  assert.deepEqual(clean.g.log, []);
  assert.deepEqual(g.log, ['bail']);
  assert.ok(speed < clean.speed * 0.55, `${speed.toFixed(1)} m/s, against ${clean.speed.toFixed(1)} for a clean landing`);
  assert.equal(g.tricks.do('kickflip'), false, 'the board is gone for a moment');
  g.run(1);
  assert.equal(g.tricks.do('kickflip'), true);
});

/** A glider on the way down from a jump, too low to finish a flip. */
function lateJump() {
  const g = glider();
  g.hero.jump();
  g.run(0.1);
  const { position: p, velocity: v } = g.hero.body, height = () => p.y - 0.9 - g.terrain.heightAt(p.x, p.z);
  while (v.y > 0 || height() > 0.6) g.run(DT);
  assert.ok(!g.hero.grounded, 'already down');
  return g;
}

test('jumping off again the moment the board touches down does not dodge the landing', () => {
  /** Lands with Space held down, so that the next jump starts in the very same step. */
  const hop = (g) => {
    let speed = 0;
    for (let i = 0; i < 200 && !g.log.length; i++) { speed = g.hero.speedOverGround; g.hero.jump(); g.run(DT); }
    assert.ok(!g.hero.grounded, 'it did jump off again');
    return speed;
  };
  // Only possible for whoever doesn't have to wait between jumps, such as after a ramp.
  const done = glider();
  done.hero.jumpCooldown = 0;
  done.tricks.do('kickflip');
  done.run(0.5);
  const before = hop(done);
  assert.deepEqual(done.log[0].names, ['Kickflip']);
  done.run(0.3);
  assert.ok(done.hero.speedOverGround > before + 1.5, 'the speed arrives in the air');

  const late = lateJump();
  late.hero.jumpCooldown = 0;
  late.tricks.do('treflip');
  const fast = hop(late);
  assert.deepEqual(late.log, ['bail']);
  assert.ok(late.hero.speedOverGround < fast * 0.6);
});

test('turning all the way around in the air counts as a spin, and half a turn does not', () => {
  for (const [turn, names] of [[Math.PI * 2, ['360 spin']], [Math.PI, null]]) {
    const g = glider(), yaw = g.hero.yaw;
    g.hero.body.velocity.y += 7;
    g.run(1, (t) => { g.hero.yaw = g.eyes.yaw = yaw + turn * Math.min(1, t / 0.8); });
    g.run(1.5);
    assert.deepEqual(g.log[0]?.names ?? null, names);
  }
});

test('there are 2 seconds between jumps, on foot and on the board, but none between tricks in the air', () => {
  for (const glide of [false, true]) {
    const g = glider();
    g.hero.glide = glide;
    g.run(1);
    const times = [], take = g.hero.tryJump.bind(g.hero);
    let step = 0;
    g.hero.tryJump = (...args) => { step++; const jumped = take(...args); if (jumped) times.push(step * DT); return jumped; };
    g.run(9, () => g.hero.jump());
    assert.ok(times.length >= 3, `${times}`);
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] > 1.99, `${times}`);
  }

  const g = glider();
  assert.ok(g.tricks.do('kickflip'));
  while (!g.log.length) g.run(DT);
  while (!g.hero.grounded) g.run(DT);
  assert.ok(g.hero.jumpWait > 0.2, 'landed before the wait was over');
  assert.equal(g.tricks.do('kickflip'), false, 'no pop from the ground yet');
  g.run(2);
  assert.equal(g.tricks.do('kickflip'), true);
  g.run(0.5);
  assert.equal(g.tricks.do('heelflip'), true, 'the air is free');
});

test('tricks need a glide', () => {
  const g = glider();
  g.hero.glide = false;
  g.run(0.2);
  assert.equal(g.tricks.do('kickflip'), false);
});

test('there is a stall by the start and one within reach everywhere, always in the same place', () => {
  const g = buildGame({ scenery: false, seed: SEED }), h = buildGame({ scenery: false, seed: SEED });
  assert.ok(g.kiosks.nearest(g.start).distance < 15);
  for (const [x, z] of [[900, -2000], [-54321, 8765]]) {
    const a = g.kiosks.nearest({ x, z }), b = h.kiosks.nearest({ x, z });
    assert.deepEqual(a, b);
    assert.ok(a.distance < 330, `${a.distance.toFixed(0)} m away`);
  }
  // Solid: walking into it gets nowhere.
  const { spot } = g.kiosks.nearest(g.start), p = g.hero.body.position;
  g.hero.yaw = g.eyes.yaw = Math.atan2(-(spot.x - p.x), -(spot.z - p.z));
  g.hero.stick.y = 1;
  for (let i = 0; i < 360; i++) g.scene.advance(DT);
  const d = Math.hypot(p.x - spot.x, p.z - spot.z);
  assert.ok(d > 1.1 && d < 3.4, `stopped ${d.toFixed(2)} m from the middle`);
});

test('coins buy brands once, and are remembered', () => {
  const saved = new Map(), store = { get: (k) => saved.get(k) ?? null, set: (k, v) => saved.set(k, v) };
  const purse = new Purse(store), dear = BRANDS[1];
  assert.equal(purse.brand, BRANDS[0]);
  assert.equal(purse.choose(dear.id), false, 'no coins yet');
  purse.earn(dear.price + 3);
  assert.equal(purse.choose(dear.id), true);
  assert.equal(purse.coins, 3);
  purse.choose(BRANDS[0].id);
  purse.choose(dear.id);
  assert.equal(purse.coins, 3, 'paid twice');
  const later = new Purse(store);
  assert.deepEqual([later.coins, later.brand.id, [...later.owned]], [3, dear.id, [BRANDS[0].id, dear.id]]);
  for (const junk of ['{', '5', '{"coins":-9,"owned":"all","brand":"rye"}']) {
    const p = new Purse({ get: () => junk, set() {} });
    assert.deepEqual([p.coins, p.brand.id, p.owned.size], [0, BRANDS[0].id, 1]);
  }
});

test('the chosen brand is the one that burns, and a slow one lasts longer', () => {
  const left = (brand) => {
    const g = buildGame({ scenery: false, seed: SEED });
    g.horde.spawning = false;
    g.hands.brand = brand;
    for (let i = 0; i < 30; i++) g.scene.advance(DT);
    g.hands.smoke();
    for (let i = 0; i < 60 * 10; i++) { g.hands.inhaling = i > 120; g.scene.advance(DT); }
    assert.equal(g.hands.smoking.brand, brand);
    return g.hands.smoking.left;
  };
  assert.ok(left(BRANDS.find((b) => b.id === 'rye')) > left(BRANDS[0]) + 0.1);
});

test('YouTube links of every kind are understood, and other text is not', () => {
  const id = 'g6hY7dB54bc', list = 'PLu5_j_8_fpMgJEFl5xcLX0suUSrVz1yRq';
  for (const link of [id, `https://www.youtube.com/watch?v=${id}`, `youtube.com/watch?v=${id}&t=42s`, `https://youtu.be/${id}?si=abc`, `https://music.youtube.com/watch?v=${id}&list=${list}`,
    `https://m.youtube.com/shorts/${id}`, `  https://www.youtube.com/live/${id}?feature=share `, `https://www.youtube.com/embed/${id}`]) assert.deepEqual(parseLink(link), { video: id }, link);
  assert.deepEqual(parseLink(`https://www.youtube.com/playlist?list=${list}`), { list });
  for (const text of ['', 'daft punk', 'https://example.com/watch?v=g6hY7dB54bc', 'https://youtube.com.example.com/watch?v=g6hY7dB54bc', 'https://www.youtube.com/watch?v=<script>', 'https://www.youtube.com/@someone']) assert.equal(parseLink(text), null, text);
  assert.equal(searchLink(' a & b '), 'https://www.youtube.com/results?search_query=a%20%26%20b');
});

/** Stands in for YouTube's player, and records what it is told. */
function fakeYouTube() {
  const calls = [], yt = { calls, player: null };
  yt.Player = class {
    constructor(place, { events }) { yt.player = this; this.events = events; queueMicrotask(() => events.onReady()); }
    setVolume(v) { calls.push(['volume', v]); }
    loadVideoById(id) { calls.push(['video', id]); }
    loadPlaylist({ list }) { calls.push(['list', list]); }
    playVideo() { calls.push(['play']); }
    pauseVideo() { calls.push(['pause']); }
    stopVideo() { calls.push(['stop']); }
    getVideoData() { return { title: 'The real title' }; }
  };
  return yt;
}

test('the jukebox plays, moves on by itself, remembers its songs and reports problems', async () => {
  globalThis.document ??= { createElement: () => ({}) };
  globalThis.location ??= { origin: 'http://localhost:5173' };
  const yt = fakeYouTube(), saved = new Map(), store = { get: (k) => saved.get(k) ?? null, set: (k, v) => saved.set(k, v) };
  const mount = { hidden: true, replaceChildren() {} };
  saved.set('music', JSON.stringify({ volume: 30, tracks: [{ video: 'aaaaaaaaaaa', title: 'A' }, { video: 'not an id' }, { list: 'PLxxxxxxxxxxxxxxxx', title: 'L' }] }));
  const music = new Music({ mount, store, loadApi: async () => yt });
  assert.equal(music.tracks.length, 2, 'damaged entries are dropped');
  assert.equal(yt.player, null, 'nothing may load before the first song');

  await music.play(0);
  assert.equal(mount.hidden, false);
  assert.deepEqual(yt.calls, [['volume', 30], ['video', 'aaaaaaaaaaa']]);
  yt.player.events.onStateChange({ data: 1 });
  assert.ok(music.playing);
  assert.equal(new Music({ mount, store }).tracks[0].title, 'The real title');

  yt.player.events.onStateChange({ data: 0 });
  await null; await null;
  assert.deepEqual(yt.calls.at(-1), ['list', 'PLxxxxxxxxxxxxxxxx']);
  yt.player.events.onError({ data: 150 });
  assert.match(music.problem, /owner/);
  assert.equal(music.add('youtu.be/bbbbbbbbbbb'), 2);
  assert.equal(music.add('https://www.youtube.com/watch?v=bbbbbbbbbbb'), 2, 'no duplicates');
  music.remove(1);
  assert.equal(mount.hidden, true, 'removing the current song closes the player');
  assert.equal(music.tracks.length, 2);

  const offline = new Music({ mount, loadApi: async () => { throw new Error('offline'); } });
  await offline.play(0);
  assert.match(offline.problem, /reached/);
  assert.equal(mount.hidden, true);
});
