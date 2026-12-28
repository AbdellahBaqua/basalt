// The fight during a race as one player has it: weapons in hand, aim, parry and what a hit does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from '../src/index.js';
import { buildGame } from '../examples/tallgrass/game.js';
import { Battle } from '../examples/tallgrass/race/battle.js';
import { Rival, reportOf } from '../examples/tallgrass/race/rivals.js';
import { COUNTDOWN, FLAGS, LENGTHS, PARRY, SAFE, WEAPONS } from '../examples/tallgrass/race/rules.js';
import { Pickups, Volley } from '../examples/tallgrass/race/weapons.js';

const SEED = Number(process.env.SEED ?? 1);
const DT = 1 / 60;

/** Ana's side of a race against Ben, who stands wherever `ben.position` says. */
function setup() {
  const game = buildGame({ seed: SEED, lane: 0, length: LENGTHS.short, scenery: false }), { scene, hands, eyes, hero } = game;
  game.horde.spawning = false;
  const race = { number: 1, at: 5000, time: null, gone: {}, entries: [{ id: 1, name: 'Ana', time: null, out: false, item: null }, { id: 2, name: 'Ben', time: null, out: false, item: null }] };
  const ben = { position: hero.entity.position.clone(), now(out) { return out.copy(this.position); } }, sent = [], landed = [];
  let clock = 1000;
  const battle = new Battle({ race, id: 1, game, rivals: new Map([[2, ben]]), clock: () => clock, send: (m) => sent.push(m) });
  const volley = new Volley({ battle, effects: game.effects });
  scene.create({ components: [new Pickups({ battle, items: game.pickups, focus: game.player }), volley] });
  battle.parries = (kind) => hands.parries(kind);
  battle.onShot = (s) => volley.launch(s);
  battle.onLanded = (s, how) => { volley.land(s, how); landed.push(how); };
  hands.onCut = (struck) => battle.cut(struck);
  hands.onFire = (...shot) => battle.fire(...shot);
  const run = (seconds, each) => {
    for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(i * DT); clock += DT * 1000; scene.advance(DT); battle.update(); }
  };
  /** Puts Ben that many meters ahead of the view, and to the right of it. */
  const place = (ahead, right, up = 0) => {
    const s = Math.sin(eyes.yaw), c = Math.cos(eyes.yaw);
    ben.position.copy(hero.entity.position).add({ x: -s * ahead + c * right, y: up, z: -c * ahead - s * right });
  };
  const give = (item) => { race.entries[0].item = item; hands.carry(item); };
  let n = 0;
  const attack = (kind, seconds) => battle.hear({ t: 'shot', n: ++n, by: 2, at: 1, kind, lands: race.at + clock + seconds * 1000, to: null });
  run(0.6);
  return { ...game, race, battle, volley, ben, sent, landed, run, place, give, attack, get clock() { return clock; } };
}

test('the sword is there from the start, and a weapon from the course goes into the hands until it is empty', () => {
  const g = setup(), { hands } = g;
  assert.equal(hands.holding, 'sword');
  hands.take('sniper');
  hands.take('pistol');
  g.run(0.6);
  assert.equal(hands.holding, 'sword');
  g.give({ kind: 'sniper', shots: 2 });
  g.run(0.6);
  assert.deepEqual([hands.holding, hands.shots, hands.most, hands.sniper.active], ['sniper', 2, 2, true]);
  hands.take('sword');
  g.run(0.6);
  assert.equal(hands.holding, 'sword');
  hands.take('sniper');
  g.run(0.6);
  g.give({ kind: 'bazooka', shots: 1 });
  g.run(0.6);
  assert.equal(hands.holding, 'bazooka');
  g.place(40, 0);
  hands.attack();
  assert.deepEqual(g.sent.at(-1), { t: 'fire', kind: 'bazooka', at: 2 });
  g.give(null);
  g.run(1.2);
  assert.equal(hands.holding, 'sword');
});

test('riding through a weapon asks for it once, and not while it is gone', () => {
  const g = setup(), { id, position } = g.pickups[3], asked = () => g.sent.filter((m) => m.t === 'take').length;
  const stand = () => { g.hero.body.position.copy(position); g.hero.body.velocity.set(0, 0, 0); };
  g.run(0.5, stand);
  assert.deepEqual(g.sent, [{ t: 'take', id }]);
  g.race.gone = { [id]: g.race.at + g.clock + 4000 };
  g.run(3.5, stand);
  assert.equal(asked(), 1);
  g.run(1, stand);
  assert.equal(asked(), 2, 'it is back');
  g.race.time = 30;
  g.run(3, stand);
  assert.equal(asked(), 2, 'through the finish');
});

test('a sword reaches riders beside and in front, not behind or far away, and each only once a swing', () => {
  const g = setup(), cuts = () => g.sent.filter((m) => m.kind === 'sword').length;
  for (const [ahead, right, reached] of [[2.5, 0, true], [0, 2.6, true], [0.2, -2.8, true], [-2.8, 0, false], [5, 0, false]]) {
    g.sent.length = 0;
    g.place(ahead, right);
    g.hands.attack();
    g.run(0.8, () => g.place(ahead, right));
    assert.equal(cuts(), reached ? 1 : 0, `${ahead} m ahead, ${right} m to the right`);
  }
});

test('the sniper hits what it points at, unless a hill is in the way', () => {
  const g = setup(), from = g.eyes.entity.position.clone(), to = new Vec3();
  // High above the slope, where nothing is in between.
  g.place(120, 10, 30);
  const aim = () => to.copy(g.ben.position).sub(from).normalize();
  assert.equal(g.battle.inSight(from, aim()).at, 2);
  const beside = aim().clone().add({ x: 0, y: 0.03, z: 0 }).normalize();
  assert.equal(g.battle.inSight(from, beside).at, null);
  assert.equal(g.battle.inSight(from, aim().clone().negate()).at, null);
  g.ben.position.y = g.terrain.heightAt(g.ben.position.x, g.ben.position.z) - 20;
  assert.equal(g.battle.inSight(from, aim()).at, null, 'behind the ground');
  g.race.entries[1].time = 20;
  g.place(20, 0, 5);
  assert.equal(g.battle.inSight(from, aim()).at, null, 'already through the finish');
});

test('looking through the scope does not steer, and the view comes back afterwards', () => {
  const g = setup(), { eyes, hero, hands } = g, yaw = hero.yaw;
  g.give({ kind: 'sniper', shots: 2 });
  g.run(0.6);
  hands.aiming = true;
  g.run(0.6, () => eyes.look(0.2, 0));
  assert.ok(hands.scoped && g.eyes.camera.fov < 20);
  assert.ok(Math.abs(eyes.yaw - yaw) > 1 && Math.abs(hero.yaw - yaw) < 1e-9);
  hands.aiming = false;
  g.run(1.2);
  assert.ok(Math.abs(eyes.yaw - hero.yaw) < 0.01 && Math.abs(hero.yaw - yaw) < 1e-9);
  eyes.look(0.3, 0);
  assert.equal(hero.yaw, eyes.yaw);
});

test('a hit throws the rider off the board like a failed trick, and leaves them alone for a moment after that', () => {
  const g = setup(), { hero, tricks } = g;
  let bails = 0;
  tricks.onBail = () => bails++;
  hero.glide = true;
  hero.stick.y = 1;
  g.run(4);
  const before = hero.body.velocity.length();
  assert.ok(before > 4);
  g.attack('bazooka', 1.5);
  g.run(1.4);
  assert.ok(g.battle.incoming.kind === 'bazooka' && g.battle.incoming.ready);
  g.run(0.2);
  assert.deepEqual([g.landed, bails, g.battle.incoming], [['hit'], 1, null]);
  assert.ok(tricks._lost > 0 && hero.body.velocity.length() < before * 0.7);
  assert.deepEqual(g.sent.at(-1), { t: 'felt', n: 1, how: 'hit' });
  g.attack('sniper', 0.5);
  g.run(0.7);
  assert.deepEqual([g.landed.at(-1), bails], ['missed', 1]);
  g.run(SAFE / 1000);
  g.attack('sniper', 0.5);
  g.run(0.7);
  assert.deepEqual([g.landed.at(-1), bails], ['hit', 2]);
});

/** Raises the sword `lead` seconds before an attack lands. */
function parry(kind, lead, prepare) {
  const g = setup();
  prepare?.(g);
  g.attack(kind, 1);
  g.run(1.2, (t) => { g.hands.aiming = t >= 1 - lead; });
  return g.landed[0];
}

test('the sword parries a rocket if it goes up just in time, and a sniper shot only in the last instant', () => {
  assert.equal(parry('bazooka', PARRY.bazooka - 0.05), 'parried');
  assert.equal(parry('bazooka', PARRY.bazooka + 0.06), 'hit');
  assert.equal(parry('sniper', PARRY.bazooka - 0.05), 'hit');
  assert.equal(parry('sniper', PARRY.sniper - 0.05), 'parried');
  assert.equal(parry('bazooka', -1), 'hit');
  assert.ok(PARRY.sniper < PARRY.bazooka / 2);
  // With another weapon in hand there is nothing to parry with.
  assert.equal(parry('bazooka', PARRY.bazooka - 0.05, (g) => { g.give({ kind: 'sniper', shots: 2 }); g.run(0.6); }), 'hit');
});

test('a rocket stays above the ground and arrives at the rider, wherever they go meanwhile', () => {
  const g = setup();
  g.place(-60, 5);
  g.ben.position.y = g.terrain.heightAt(g.ben.position.x, g.ben.position.z) + 0.95;
  g.attack('bazooka', 2);
  g.hero.glide = true;
  g.hero.stick.y = 1;
  let last = null;
  g.run(2 - DT, () => {
    const f = g.volley._flying.get(1);
    if (!f) return;
    const p = f.entity.position;
    assert.ok(p.y > g.terrain.heightAt(p.x, p.z) + 0.5);
    last = p.distanceTo(g.hero.entity.position);
  });
  assert.ok(last < 4, `${last} m away at the end`);
  g.run(0.1);
  assert.equal(g.volley._flying.size, 0);
});

test('others see which weapon a rider holds, and when the sword is up or swung', () => {
  const g = setup();
  const seen = () => {
    const rival = new Rival({ clock: () => 100 });
    g.scene.create({ components: [rival] });
    rival.report(reportOf(g, 50, 0));
    g.run(0.1);
    const { weapon, guarding, swinging } = rival.hero;
    rival.entity.destroy();
    return [weapon, guarding, swinging];
  };
  assert.deepEqual(seen(), ['sword', false, false]);
  g.hands.aiming = true;
  g.run(0.1);
  assert.deepEqual(seen(), ['sword', true, false]);
  g.hands.aiming = false;
  g.run(0.1);
  g.hands.attack();
  assert.deepEqual(seen(), ['sword', false, true]);
  g.run(0.6);
  for (const kind of WEAPONS.slice(1)) {
    g.give({ kind, shots: 1 });
    g.run(0.8);
    assert.deepEqual(seen(), [kind, false, false]);
  }
  assert.ok(FLAGS.guard > FLAGS.weapon * 3 && COUNTDOWN > 0);
});
