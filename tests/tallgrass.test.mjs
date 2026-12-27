// Plays the field game without a screen, through the same calls that the keyboard and mouse make.
import test from 'node:test';
import assert from 'node:assert/strict';
import { RigidBody, Vec3 } from '../src/index.js';
import { buildGame } from '../examples/tallgrass/game.js';
import { MAX_HILL, Terrain } from '../examples/tallgrass/land.js';
import { Strawman } from '../examples/tallgrass/strawman.js';

/** One land for the tests that don't ask for another. Any seed has to do: the environment variable SEED tries a different one. */
const SEED = Number(process.env.SEED ?? 1);
const DT = 1 / 60;
const near = (a, b, eps, what) => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} is not within ${eps} of ${b}`);

function start({ enemies = false, seed = SEED } = {}) {
  const game = buildGame({ scenery: false, seed });
  game.horde.spawning = enemies;
  game.run = (seconds, each) => { for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(i * DT); game.scene.advance(DT); } };
  game.feet = () => game.hero.body.position.y - 0.9;
  game.aimAt = (target) => {
    const d = Vec3.from(target).sub(game.eyes.entity.position);
    game.eyes.yaw = game.hero.yaw = Math.atan2(-d.x, -d.z);
    game.eyes.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z));
  };
  /** Puts a strawman straight ahead. It stands still unless `awake`. */
  game.meet = (distance, { size = 1, awake = false } = {}) => {
    const { x, z } = game.hero.body.position, yaw = game.hero.yaw;
    const s = game.horde.spawn({ x: x - Math.sin(yaw) * distance, z: z - Math.cos(yaw) * distance }, size);
    if (!awake) s.onFixedUpdate = () => s.walker.move.set(0, 0, 0);
    return s;
  };
  game.run(0.5);
  return game;
}

test('the land is hilly everywhere, within its stated limits, and always the same', () => {
  const land = new Terrain(SEED), same = new Terrain(SEED);
  let low = Infinity, high = -Infinity, steepest = 0, plain = 0, count = 0;
  for (const origin of [0, 40000, -900000]) {
    for (let i = 0; i < 4000; i++) {
      const x = origin + (i % 64) * 13.7, z = origin * 0.7 + Math.floor(i / 64) * 13.7, h = land.heightAt(x, z), n = land.normalAt(x, z), base = land.baseAt(x, z);
      assert.equal(h, same.heightAt(x, z));
      low = Math.min(low, h - base);
      high = Math.max(high, h - base);
      steepest = Math.max(steepest, Math.hypot(n.x, n.z) / n.y);
      // An even slope is as dull as a plain.
      if (Math.hypot(n.x / n.y + land.baseAt(1, 0), n.z / n.y + land.baseAt(0, 1)) < 0.035) plain++;
      count++;
    }
  }
  assert.ok(high - low > 25, `only ${high - low} m between lowest and highest`);
  assert.ok(high < MAX_HILL && low > -MAX_HILL);
  assert.ok(steepest < 1.4, `slope of ${steepest}`);
  assert.ok(plain / count < 0.12, `${((100 * plain) / count).toFixed(0)}% is an even slope`);
});

test('every run has its own way down, all around the compass, and its own hills', () => {
  const lands = Array.from({ length: 400 }, (_, seed) => new Terrain(seed)), sectors = new Array(8).fill(0);
  for (const land of lands) {
    sectors[Math.floor((land.facing / (Math.PI * 2)) * 8)]++;
    const { x, z } = land.down, drop = land.heightAt(0, 0) - land.heightAt(x * 4000, z * 4000), level = land.heightAt(-z * 4000, x * 4000) - land.heightAt(0, 0);
    assert.ok(Math.abs(drop - 1000) < 2 * MAX_HILL && Math.abs(level) < 2 * MAX_HILL, `seed ${land.seed}: ${drop.toFixed(0)} m down, ${level.toFixed(0)} m across`);
  }
  assert.ok(Math.min(...sectors) > 25, `runs per eighth of the compass: ${sectors}`);
  // Seen from the player's side, turned so that down is ahead, two runs still differ.
  const profile = (land) => Array.from({ length: 40 }, (_, i) => land.heightAt(land.down.x * i * 10, land.down.z * i * 10) + i * 2.5);
  const [a, b] = [profile(lands[3]), profile(lands[4])];
  assert.ok(Math.max(...a.map((h, i) => Math.abs(h - a[0] - b[i] + b[0]))) > 4);
  assert.notEqual(buildGame({ scenery: false }).terrain.facing, buildGame({ scenery: false }).terrain.facing, 'a new game without a seed gets a new land');
});

test('the stall by the start is in view, but never in the way down', () => {
  for (let seed = 0; seed < 40; seed++) {
    const { kiosks, start: from, eyes, terrain } = buildGame({ scenery: false, seed }), x = kiosks.first.x - from.x, z = kiosks.first.z - from.z;
    const along = x * terrain.down.x + z * terrain.down.z, beside = Math.abs(x * terrain.down.z - z * terrain.down.x);
    assert.ok(along < 0 || beside > 5, `seed ${seed}: ${beside.toFixed(1)} m beside the way down`);
    assert.ok((-Math.sin(eyes.yaw) * x - Math.cos(eyes.yaw) * z) / 12 > 0.85, `seed ${seed}: out of view`);
  }
});

test('games with different lands run side by side without disturbing each other', () => {
  const glide = (g) => { g.hero.glide = true; g.hero.yaw = g.terrain.facing; }, end = (g) => g.hero.body.position.toArray();
  const alone = [21, 22].map((seed) => { const g = start({ seed }); glide(g); g.run(6); return end(g); });
  const both = [21, 22].map((seed) => start({ seed }));
  both.forEach(glide);
  for (let i = 0; i < 360; i++) for (const g of both) g.run(DT);
  assert.deepEqual(both.map(end), alone);
});

test('a glide down the mountain goes on from anywhere, whichever way it runs, with nothing held but Shift, and ramps throw it into the air', () => {
  let jumps = 0, minutes = 0;
  for (const [seed, x, z] of [[SEED, 0, 0], [2, 311, -900], [3, -640, 420], [4, 2222, -7000], [5, -5100, 3300], [6, 90, -40000]]) {
    const g = start({ seed }), { body } = g.hero;
    body.position.set(x, g.terrain.heightAt(x, z) + 1, z);
    body.velocity.set(0, 0, 0);
    g.hero.yaw = g.eyes.yaw = g.terrain.facing;
    g.run(0.4);
    g.hero.glide = true;
    let slowest = Infinity, air = 0, from = body.position.y;
    g.run(40, (t) => {
      if (t > 8) slowest = Math.min(slowest, g.hero.speedOverGround);
      air = g.hero.grounded ? 0 : air + DT;
      if (Math.abs(air - 0.5) < DT / 2) jumps++;
    });
    minutes += 40 / 60;
    assert.ok(slowest > 4, `slowed to ${slowest.toFixed(1)} m/s after starting at ${x}, ${z} on land ${seed}`);
    assert.ok(from - body.position.y > 100, `only ${(from - body.position.y).toFixed(0)} m lower after 40 s`);
  }
  assert.ok(jumps / minutes > 0.4, `${jumps} jumps in ${minutes.toFixed(1)} minutes`);
});

test('walking keeps to the ground, uphill and down', () => {
  const g = start();
  let worst = 0;
  g.hero.stick.y = 1;
  g.run(14, (t) => {
    g.hero.yaw = t * 0.5;
    const { x, z } = g.hero.body.position;
    if (t > 0.5) worst = Math.max(worst, Math.abs(g.feet() - g.terrain.heightAt(x, z)));
  });
  assert.ok(g.hero.distance > 65, `covered only ${g.hero.distance.toFixed(0)} m`);
  assert.ok(worst < 0.3, `feet were ${worst.toFixed(2)} m off the ground`);
});

test('gliding downhill gets far faster than walking, and flat ground wears the speed off', () => {
  const g = start();
  let top = 0;
  g.hero.glide = true;
  g.hero.stick.y = 1;
  g.run(12, () => { top = Math.max(top, g.hero.speedOverGround); assert.ok(g.feet() - g.terrain.heightAt(g.hero.body.position.x, g.hero.body.position.z) > -0.12, 'went into the ground'); });
  assert.ok(top > 12, `top speed was ${top.toFixed(1)} m/s`);
  assert.ok(top < 45, `top speed was ${top.toFixed(1)} m/s`);
  g.hero.stick.y = -1;
  g.run(6);
  assert.ok(g.hero.speedOverGround < 8, 'braking should slow it down');
});

test('looking to one side steers a glide', () => {
  const g = start(), course = () => Math.atan2(-g.hero.body.velocity.x, -g.hero.body.velocity.z);
  g.hero.glide = true;
  g.hero.stick.y = 1;
  g.run(3.5);
  const before = course(), speed = g.hero.speedOverGround;
  g.hero.yaw += 0.7;
  g.run(1.2);
  const turned = Math.atan2(Math.sin(course() - before), Math.cos(course() - before));
  assert.ok(turned > 0.3, `turned ${turned.toFixed(2)} rad`);
  assert.ok(g.hero.speedOverGround > speed * 0.6, 'a turn should keep most of the speed');
});

test('a jump leaves the ground and comes back to it', () => {
  const g = start(), base = g.feet();
  let peak = 0;
  g.hero.jump();
  g.run(1.5, () => { peak = Math.max(peak, g.feet() - base); });
  near(peak, 1.15, 0.12, 'jump height');
  assert.ok(g.hero.grounded);
});

test('three shots to the body or one to the head fell a strawman', () => {
  for (const [aim, shots] of [[0, 3], [0.96, 1]]) {
    const g = start(), s = g.meet(9);
    let hits = 0;
    g.hands.onHit = () => hits++;
    g.hands.aiming = true;
    g.run(0.6);
    for (let i = 0; i < shots; i++) {
      assert.ok(s.alive, `down after ${i} shots`);
      g.aimAt(s.body.position.clone().add({ x: 0, y: aim, z: 0 }));
      g.run(DT * 2);
      g.hands.attack();
      g.run(0.5);
    }
    assert.equal(hits, shots);
    assert.ok(!s.alive, 'still standing');
    assert.equal(g.horde.felled, 1);
    assert.equal(g.hands.rounds, 12 - shots);
  }
});

test('an empty pistol reloads', () => {
  const g = start();
  for (let i = 0; i < 12; i++) { g.hands.attack(); g.run(0.2); }
  assert.equal(g.hands.rounds, 0);
  g.hands.attack();
  g.run(1.6);
  assert.equal(g.hands.rounds, 12);
});

test('the sword knocks back, and cuts harder at speed', () => {
  const g = start();
  g.hands.take('sword');
  g.run(0.6);
  assert.equal(g.hands.holding, 'sword');
  const s = g.meet(1.7);
  g.run(0.3);
  g.aimAt(s.body.position.clone().add({ x: 0, y: 0.3, z: 0 }));
  g.hands.attack();
  let push = 0;
  g.run(0.5, () => { push = Math.max(push, s.body.velocity.length()); });
  near(s.health, 48, 5, 'health after one cut');
  assert.ok(push > 3, `knocked back at ${push.toFixed(1)} m/s`);

  const fast = s.health;
  s.entity.destroy();
  g.horde.alive.delete(s);
  const other = g.meet(5);
  g.run(0.2);
  g.aimAt(other.body.position);
  g.hero.glide = true;
  g.hero.body.velocity.copy(g.eyes.entity.forward().scale(15));
  g.run(0.05);
  g.hands.attack();
  g.run(0.5);
  assert.ok(!other.alive, `a cut at speed left ${other.health.toFixed(0)} health (a slow one leaves ${fast.toFixed(0)})`);
});

test('a felled strawman falls to pieces that settle on the ground', () => {
  const g = start(), s = g.meet(6), at = s.body.position.clone();
  s.hurt({ damage: 500, point: at, impulse: new Vec3(120, 30, 60), cut: true });
  g.run(0.1);
  const pieces = g.scene.roots.filter((e) => e.name === 'Remains').map((e) => e.get(RigidBody).body);
  assert.equal(pieces.length, 7);
  assert.equal(g.scene.physics.joints.length, 4, 'one of five joints should be cut');
  g.run(6);
  for (const b of pieces) {
    const above = b.position.y - g.terrain.heightAt(b.position.x, b.position.z);
    assert.ok(above > -0.05 && above < 1, `a piece ended ${above.toFixed(2)} m above the ground`);
    assert.ok(b.velocity.length() < 0.4, `a piece still moves at ${b.velocity.length().toFixed(2)} m/s`);
  }
  g.run(4);
  assert.equal(g.scene.physics.joints.length, 0, 'the remains should be cleared away');
});

test('strawmen notice the player, give chase and strike; the field refills', () => {
  const g = start({ enemies: true }), s = g.meet(12, { awake: true });
  s.yaw = g.hero.yaw + Math.PI;
  const states = new Set();
  g.run(9, () => states.add(s.state));
  for (const state of ['notice', 'chase', 'windup', 'strike']) assert.ok(states.has(state), `never got to "${state}": ${[...states]}`);
  assert.ok(g.hero.health < 100, 'never landed a hit');
  assert.ok(g.horde.alive.size >= 4, `${g.horde.alive.size} strawmen after 9 s`);
  assert.equal([...g.scene.query(Strawman)].length, g.horde.alive.size);
});

test('running out of health ends the game once', () => {
  const g = start();
  let falls = 0;
  g.hero.onFall = () => falls++;
  for (let i = 0; i < 10; i++) g.hero.hurt(15, new Vec3());
  assert.equal(falls, 1);
  assert.equal(g.hero.health, 0);
});

test('a cigarette is lit, smoked and thrown away', () => {
  const g = start(), stages = [];
  g.hands.smoke();
  let puffs = 0;
  g.run(60, (t) => {
    g.hands.inhaling = t > 2 && t % 4 < 2.4;
    const s = g.hands.smoking;
    if (s && s.stage !== stages.at(-1)) stages.push(s.stage);
    if (s?.exhale > 0 && !g.was) puffs++;
    g.was = s?.exhale > 0;
  });
  assert.deepEqual(stages, ['lighting', 'lit']);
  assert.ok(puffs >= 3, `${puffs} puffs`);
  assert.equal(g.hands.smoking, null);
});
