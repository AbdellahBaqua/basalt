// Whole races between two players over real connections.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../server/room.mjs';
import { createWebServer } from '../server/web.mjs';
import { REPORT_LENGTH, progressAt } from '../examples/tallgrass/race/rules.js';
import { Vec3 } from '../src/index.js';
import { Friend } from './friend.mjs';

const SEED = Number(process.env.SEED ?? 1);
const DT = 1 / 60;
const turn = () => new Promise((done) => setImmediate(done));

/** A server whose time only passes when the test says so, which makes a race take seconds instead of a minute. */
async function setup(...names) {
  const world = { t: 5000 }, now = () => world.t, server = createWebServer({ room: new Room({ now, seed: () => SEED }) });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `ws://127.0.0.1:${server.address().port}/race`, friends = [];
  const until = async (what, seconds, each) => {
    for (let i = 0; i < seconds * 60; i++) {
      if (what()) return;
      world.t += DT * 1000;
      server.room.tick();
      for (const f of friends) f.step(DT);
      each?.();
      // Messages travel between the steps.
      await turn();
      await turn();
    }
    assert.fail(`still waiting for: ${what}`);
  };
  for (const name of names) {
    friends.push(new Friend({ url, name, now }));
    await until(() => friends.at(-1).room, 20);
  }
  return { server, world, until, friends, stop: async () => { for (const f of friends) f.link.close(); await server.shut(); } };
}

test('two riders race down the same mountain to the finish', async () => {
  const { server, until, friends: [a, b], stop } = await setup('Ana', 'Ben');
  try {
    assert.deepEqual(b.room.riders.map((r) => r.name), ['Ana', 'Ben']);
    a.link.send({ t: 'length', value: 'short' });
    await until(() => b.room.length === 'short', 2);
    for (const f of [a, b]) f.ready();
    await until(() => a.race?.at && b.race?.at, 10);
    assert.equal(a.race.at, b.race.at);
    for (const x of [-300, 10, 700]) assert.equal(a.race.game.terrain.heightAt(x, x / 3), b.race.game.terrain.heightAt(x, x / 3));
    const [p, q] = [a, b].map((f) => f.race.game.hero.entity.position), gap = Math.hypot(p.x - q.x, p.z - q.z);
    assert.ok(gap > 2 && gap < 3, `${gap} m apart at the start`);
    for (const f of [a, b]) assert.ok(Math.abs(progressAt(f.race.game.terrain, f.race.game.start, f.race.game.hero.entity.position)) < 0.5);

    const start = { ...a.race.game.hero.entity.position };
    await until(() => a.link.now > a.race.at, 6);
    assert.ok(Math.hypot(p.x - start.x, p.z - start.z) < 0.5, 'nobody moves before the start');

    // What Ben hears of Ana is where Ana is.
    let furthest = 0;
    await until(() => server.room.phase === 'lobby', 260, () => {
      const heard = b.others.get(a.id);
      if (heard && a.race.time === null) furthest = Math.max(furthest, a.race.far - heard[REPORT_LENGTH - 1]);
    });
    assert.ok(furthest < 8, `up to ${furthest.toFixed(1)} m behind`);
    await until(() => b.room.results, 2);
    const { results } = b.room;
    assert.equal(results.length, 2);
    for (const r of results) assert.ok(r.time > 20 && r.time < 200, `${r.name}: ${r.time}`);
    assert.ok(results[0].time <= results[1].time);
    assert.ok(Math.abs(results.find((r) => r.name === 'Ana').time - a.race.time) < 1e-6);
  } finally { await stop(); }
});

test('a rocket follows another rider all the way over the network, and throws them off the board', async () => {
  const { until, friends: [a, b], stop } = await setup('Ana', 'Ben');
  try {
    for (const f of [a, b]) f.ready();
    await until(() => a.race?.at && b.race?.at, 10);
    await until(() => a.race.far > 20 && b.race.far > 20, 30);
    // Puts Ana next to a bazooka, wherever the ride has led.
    const { game, battle } = a.race, there = game.pickups.find((p) => p.kind === 'bazooka' && p.far > a.race.far);
    await until(() => battle.item, 3, () => game.hero.body.position.copy(there.position));
    assert.equal(battle.item.kind, 'bazooka');
    await until(() => battle.rivals.has(b.id), 2);
    const { hero, tricks } = b.race.game;
    let before = 0;
    assert.equal(battle.fire('bazooka', game.hero.entity.position, new Vec3(0, 0, 1)), true);
    await until(() => tricks._lost > 0, 8, () => { if (!tricks._lost) before = hero.body.velocity.length(); });
    assert.ok(hero.body.velocity.length() < before * 0.6, `${before} m/s before, ${hero.body.velocity.length()} after`);
    await until(() => a.hits.length, 2);
    assert.deepEqual([a.hits[0], b.hits[0]], Array(2).fill({ by: a.id, at: b.id, kind: 'bazooka', how: 'hit' }));
    assert.equal(battle.item, null);
  } finally { await stop(); }
});

test('a rider whose connection breaks comes back into the same race', async () => {
  const { server, until, friends: [a, b], stop } = await setup('Ana', 'Ben');
  try {
    for (const f of [a, b]) f.ready();
    await until(() => a.race?.at && b.race?.at, 10);
    await until(() => b.race.far > 40, 40);
    const { id } = b, seen = [];
    b.link.onState = (s) => seen.push(s);
    b.link._socket.cut();
    await until(() => seen.at(-1) === 'broken', 2);
    // Link waits in real time, which hardly passes here.
    await new Promise((done) => setTimeout(done, 450));
    await until(() => seen.at(-1) === 'open', 5);
    assert.equal(b.id, id);
    const { far } = server.room.race.entries.get(id);
    await until(() => server.room.race.entries.get(id).far > far + 5, 20);
    assert.equal(server.room.race.entries.get(id).out, false);
  } finally { await stop(); }
});
