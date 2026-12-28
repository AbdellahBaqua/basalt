// How the other riders look from here, and the course.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGame } from '../examples/tallgrass/game.js';
import { Finish, Rival, reportOf } from '../examples/tallgrass/race/rivals.js';
import { FLAGS, REPORTS, REPORT_LENGTH, progressAt } from '../examples/tallgrass/race/rules.js';
import { TRICKS } from '../examples/tallgrass/tricks.js';

const SEED = Number(process.env.SEED ?? 1);
const DT = 1 / 60;

/** A game with one rival, whose reports come from `ride`, `late` milliseconds after they were made. */
function watch({ late = () => 40, seconds = 9 } = {}) {
  const from = buildGame({ seed: SEED, lane: 1.25, view: false }), to = buildGame({ seed: SEED, lane: -1.25, scenery: false });
  to.horde.spawning = false;
  let clock = 0, owed = 0;
  const rival = new Rival({ clock: () => clock }), post = [], track = [], out = [];
  to.scene.create({ components: [rival] });
  rival.place(from.hero.entity.position, from.terrain.facing);
  from.hero.glide = true;
  from.hero.stick.y = 1;
  for (let i = 0; i < seconds * 60; i++) {
    clock += DT * 1000;
    from.hero.yaw = from.terrain.facing + 0.4 * Math.sin(clock / 900);
    if (i === 240) from.tricks.do('kickflip');
    from.scene.advance(DT);
    track.push({ t: clock, ...{ x: from.hero.entity.position.x, y: from.hero.entity.position.y, z: from.hero.entity.position.z }, trick: from.tricks.trick?.key ?? null });
    owed += DT;
    // As with TCP, nothing overtakes what was sent before it.
    if (owed >= 1 / REPORTS - 1e-9) { owed -= 1 / REPORTS; post.push({ at: Math.max(clock + late(i), post.at(-1)?.at ?? 0), r: reportOf(from, clock, 0) }); }
    while (post.length && post[0].at <= clock) rival.report(post.shift().r);
    to.scene.advance(DT);
    const { x, y, z } = rival.position;
    out.push({ t: clock, x, y, z, behind: rival._behind, trick: rival.tricks.trick?.key ?? null });
  }
  return { from, to, rival, track, out };
}

/** How far a shown place is from where the rider was at the moment that is being shown. */
function errorOf({ track }, o) {
  const i = Math.min(track.length - 2, Math.max(0, Math.floor((o.t - o.behind) / (DT * 1000)) - 1)), k = (o.t - o.behind) / (DT * 1000) - 1 - i;
  return Math.hypot(...['x', 'y', 'z'].map((c) => o[c] - (track[i][c] + (track[i + 1][c] - track[i][c]) * k)));
}

test('another rider is shown where they were a moment ago, tricks included', () => {
  const w = watch(), later = w.out.slice(60), errors = later.map((o) => errorOf(w, o));
  assert.ok(Math.max(...errors) < 0.25, `off by up to ${Math.max(...errors).toFixed(2)} m`);
  assert.ok(later.at(-1).behind < 160, `${later.at(-1).behind.toFixed(0)} ms in the past`);
  assert.ok(w.track.some((p) => p.trick === 'kickflip') && w.out.some((o) => o.trick === 'kickflip'));
  assert.ok(w.rival.tricks.board.active);
  const frames = (list) => list.filter((o) => o.trick).length * DT;
  assert.ok(Math.abs(frames(w.out) - TRICKS.kickflip.time) < 0.12, `${frames(w.out).toFixed(2)} s of kickflip`);
});

test('a jumpy connection does not make the other rider jump', () => {
  // Every so often everything is held up for a quarter of a second and then comes at once.
  let free = 0;
  const late = (i) => { if (i % 90 < 15) free = Math.max(free, (15 - (i % 90)) * DT * 1000); const wait = 50 + free; free = Math.max(0, free - 50); return wait; };
  const w = watch({ late, seconds: 12 }), later = w.out.slice(240);
  let worst = 0;
  for (let i = 1; i < later.length; i++) {
    const [a, b] = [later[i - 1], later[i]], step = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
    worst = Math.max(worst, step);
  }
  const fastest = Math.max(...w.track.slice(1).map((p, i) => Math.hypot(p.x - w.track[i].x, p.y - w.track[i].y, p.z - w.track[i].z)));
  assert.ok(worst < fastest * 1.6, `a step of ${worst.toFixed(2)} m, when the rider never did more than ${fastest.toFixed(2)} m`);
});

test('over a usual connection the other rider moves evenly and close to where they are now', () => {
  let s = 9;
  const random = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
  // 34 to 42 ms, and one report in 250 gets lost on the way and has to be sent again.
  const w = watch({ late: () => 34 + 8 * random() ** 2 + (random() < 1 / 250 ? 220 : 0), seconds: 24 }), later = w.out.slice(240);
  const speeds = (list) => list.slice(1).map((o, i) => Math.hypot(o.x - list[i].x, o.z - list[i].z) / DT);
  const jolts = (list) => speeds(list).slice(1).map((v, i, all) => Math.abs(v - (i ? all[i - 1] : speeds(list)[0])));
  // Landing a trick gives the rider a push, which is meant to be seen.
  const seen = Math.max(...jolts(later)), real = Math.max(...jolts(w.track.slice(200)));
  assert.ok(seen < Math.max(3, real * 1.2), `the speed changes by ${seen.toFixed(1)} m/s from one picture to the next, and the rider's own by ${real.toFixed(1)}`);
  const behind = later.reduce((n, o) => n + o.behind, 0) / later.length;
  assert.ok(behind < 125, `${behind.toFixed(0)} ms in the past`);
});

test('the report says what others need, and the rider without a board has none', () => {
  const g = buildGame({ seed: SEED, lane: 0, view: false }), r = reportOf(g, 1234.56, 7);
  assert.equal(r.length, REPORT_LENGTH);
  assert.ok(r.every(Number.isFinite));
  assert.equal(r[0], 1235);
  g.tricks._lost = 0.5;
  const lost = reportOf(g, 1300, 7);
  assert.ok(lost[9] & FLAGS.noBoard);
  let now = 1400;
  const to = buildGame({ seed: SEED, lane: 2, scenery: false }), rival = new Rival({ clock: () => now });
  to.scene.create({ components: [rival] });
  rival.report(lost);
  to.scene.advance(DT);
  assert.equal(rival.tricks.board.active, false);
  rival.report(lost.map((n) => n - 50));
  assert.equal(rival._reports.length, 1, 'older than the last one');

  const { body } = rival;
  rival.hidden = true;
  to.scene.advance(DT);
  assert.equal(body.active, false);
  rival.hidden = false;
  rival.report(reportOf(g, 1400, 7).map((n, i) => (i === 9 ? 1 : n)));
  now = 1800;
  for (let i = 0; i < 20; i++) to.scene.advance(DT);
  assert.ok(body.active && rival.tricks.board.active, 'back again');
  rival.entity.destroy();
  to.scene.advance(DT);
  assert.ok(body.destroyed);
});

test('the start is fair and free, and the finish lies straight down the mountain', () => {
  for (let seed = SEED; seed < SEED + 12; seed++) {
    const g = buildGame({ seed, lane: 8.75, view: false }), { start, terrain, hero, landmarks } = g;
    assert.equal(g.kiosks, null);
    assert.equal(hero.yaw, terrain.facing);
    for (const lane of [-8.75, 0, 8.75]) {
      const x = start.x - terrain.down.z * lane, z = start.z + terrain.down.x * lane;
      assert.ok(Math.abs(progressAt(terrain, start, { x, z })) < 1e-6);
      landmarks.solids(x, z, (sx, sz, r) => assert.ok(Math.hypot(sx - x, sz - z) > r + 1, `seed ${seed}, lane ${lane}`));
    }
  }
  const g = buildGame({ seed: SEED, lane: 0, scenery: false });
  const finish = g.scene.create({ components: [new Finish({ start: g.start, length: 1000 })] });
  for (const part of finish.children) assert.ok(Math.abs(progressAt(g.terrain, g.start, part.position) - 1000) < 0.01);
});
