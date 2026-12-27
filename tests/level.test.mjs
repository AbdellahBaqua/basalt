// Plays the demo from start to finish with a simple bot. If a change to the engine or the level
// makes the course impossible, this fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLevel } from '../examples/lamplighter/level.js';
import { Player } from '../examples/lamplighter/player.js';
import { Autopilot } from '../examples/lamplighter/autopilot.js';
import { RigidBody, Vec3 } from '../src/index.js';

const DT = 1 / 60;

test('the course can be finished, and every lamp lights along the way', () => {
  const log = [];
  const level = buildLevel({
    onLamp: (n) => log.push(`lamp ${n}`),
    onFall: () => log.push('fall'),
    onWin: () => log.push('win'),
  });
  const { scene, player } = level, pilot = player.add(new Autopilot());
  let time = 0;
  while (!level.won) {
    scene.advance(DT);
    time += DT;
    const where = `at ${player.position.toArray().map((v) => v.toFixed(1))}, step ${pilot.index} ${JSON.stringify(pilot.step)}`;
    assert.ok(!log.includes('fall'), `fell off ${where}`);
    assert.ok(pilot.elapsed < 25 && !pilot.done, `stuck ${where}`);
  }
  assert.deepEqual(log, [...level.lamps.map((_, i) => `lamp ${i + 1}`), 'win']);
  assert.ok(time < 90, `took ${time.toFixed(0)} s`);
});
test('falling returns the marble to the last lit lamp', () => {
  let falls = 0;
  const level = buildLevel({ onFall: () => falls++ });
  const { scene, player } = level;
  scene.advance(DT);
  player.get(RigidBody).teleport([0, 1, -4]);
  for (let i = 0; i < 10; i++) scene.advance(DT);
  assert.equal(level.lamps[0].lit, true);
  player.get(RigidBody).teleport([30, 0, 0]);
  for (let i = 0; i < 180; i++) scene.advance(DT);
  assert.equal(falls, 1);
  assert.ok(player.position.distanceTo(new Vec3(0, 0.5, -4)) < 0.5);
});

test('the gate stays shut, and says why, until every lamp is lit', () => {
  let locked = 0;
  const level = buildLevel({ onLocked: (n) => { locked = n; } });
  const { scene, player } = level;
  scene.advance(DT);
  player.get(RigidBody).teleport([2, 10.6, -94]);
  for (let i = 0; i < 120; i++) { player.get(Player).move.set(0, 0, -1); scene.advance(DT); }
  assert.equal(level.won, false);
  assert.equal(locked, level.lamps.length);
  assert.ok(player.position.z > -96, 'must not get through the bars');
});

test('the plank bridge settles and holds together', () => {
  const { scene } = buildLevel();
  for (let i = 0; i < 600; i++) scene.advance(DT);
  const planks = [];
  for (const r of scene.roots) if (r.name === 'Plank') planks.push(r);
  assert.equal(planks.length, 13);
  for (const p of planks) {
    assert.ok(p.position.y > 0.6 && p.position.y < 2.05, `plank at height ${p.position.y}`);
    assert.ok(p.get(RigidBody).velocity.length() < 0.05, 'plank still moving');
  }
});
