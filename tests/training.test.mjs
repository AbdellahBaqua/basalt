// The training environment, the replay in the real game, and the learning itself.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Random } from '../src/index.js';
import { buildGame } from '../examples/tallgrass/game.js';
import { GlideEnv, KEPT, playRide } from '../training/env.js';
import { CHOICES, DECISION_TIME, SEEN, STEPS, observe } from '../training/pilot.js';
import { Policy, decode, encode } from '../training/policy.js';
import { Adam, Learner, SETTINGS, Scales, TEST_LANDS, learningFrom } from '../training/ppo.js';
import { Replay } from '../training/replay.js';
import { DEFAULTS, ITEMS, changed, complete, pointsAt, pointsFor, problemWith } from '../training/settings.js';

const SEED = Number(process.env.SEED ?? 1);
const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a} instead of ${b}`);

/** Presses everything at random, with a few longer glides in between. */
function restless(random) {
  let left = 0, action = [3, 1, 0];
  return () => {
    if (left-- <= 0) {
      left = random.next() < 0.3 ? 12 : 1;
      action = CHOICES.map((n) => Math.floor(random.next() * n));
    }
    return action;
  };
}

/** The full game, with everything there is to see, driven by a recording. */
function watch(recording) {
  const replay = new Replay(recording), game = buildGame({ seed: replay.seed, driver: replay.pilot, weather: { hour: 15, change: Infinity } });
  game.horde.spawning = game.skies.running = false;
  replay.begin(game);
  return { replay, game };
}

test('points are the km/h above 50, and slower than that costs points', () => {
  near(pointsAt(50 / 3.6), 0, 1e-9, 'at 50 km/h');
  near(pointsAt(80 / 3.6), 30, 1e-9, 'at 80 km/h');
  near(pointsAt(0), -50, 1e-9, 'standing still');
  const env = new GlideEnv({ ride: 80 });
  env.reset(SEED);
  let sum = 0;
  while (!env.over) sum += env.step([3, 1, 0]);
  const { points, kmh, seconds } = env.summary();
  near(points, sum, 1e-9, 'the sum of all steps');
  near(points, (kmh - 50) * seconds, 1e-6, 'average speed above 50, times the time');
});

test('the reward follows the settings, tricks and crashes included', () => {
  const settings = { ...DEFAULTS, par: 80, above: 2, below: 0.5, trick: 30, bail: 12 };
  near(pointsAt(100 / 3.6, settings), 40, 1e-9, '20 km/h above');
  near(pointsAt(60 / 3.6, settings), -10, 1e-9, '20 km/h below');
  near(pointsFor(3, 1, settings), 78, 1e-9, 'three tricks and a crash');

  // The same ride, by both rewards. Speed alone has to explain what the tricks don't.
  const ride = (s) => { const env = new GlideEnv({ settings: s, ride: 250 }); return playRide(env, SEED, restless(new Random(5)), { record: true, yaw: 1 }); };
  const usual = ride(DEFAULTS), other = ride(settings), speedOnly = ride({ ...settings, trick: 0, bail: 0 });
  assert.deepEqual(other.recording.states, usual.recording.states, 'the reward does not change the ride');
  assert.ok(other.tricks > 0 && other.bails > 0);
  near(other.points - speedOnly.points, other.tricks * 30 - other.bails * 12, 1e-6, 'what tricks and crashes are worth');
  const { events } = other.recording;
  assert.equal(events.reduce((a, e) => a + e[1], 0), other.tricks);
  assert.equal(events.reduce((a, e) => a + e[2], 0), other.bails);
});

test('settings that make no sense are turned down, and rides follow the ones that do', () => {
  for (const item of ITEMS) assert.equal(problemWith(item.key, item.value), null, `the default of ${item.key}`);
  assert.match(problemWith('par', 500), /between 0 and 200/);
  assert.match(problemWith('epochs', 2.5), /whole/);
  assert.match(problemWith('par', NaN), /number/);
  assert.match(problemWith('speed', 1), /no setting/);
  assert.deepEqual(complete({ par: 80, epochs: 'many', speed: 3 }), { ...DEFAULTS, par: 80 });
  assert.deepEqual(changed({ ...DEFAULTS, par: 80 }), { par: 80 });
  assert.deepEqual(complete(null), { ...DEFAULTS });

  assert.equal(new GlideEnv({ settings: { ...DEFAULTS, ride: 20 } }).ride, 200);
  near(learningFrom(DEFAULTS).discount, 0.99, 1e-12, 'looking 10 seconds ahead');
  near(learningFrom({ ...DEFAULTS, trick: 500 }).pointScale, 0.002, 1e-12, 'big prizes are brought down to size');
  assert.ok(learningFrom({ ...DEFAULTS, above: 0, below: 0 }).pointScale > 0);
});

test('the agent has to wait between jumps, for as long as the settings say, and sees how long', () => {
  /** Seconds between jumps, with the jump key held all the time. */
  const gaps = (cooldown) => {
    const env = new GlideEnv({ settings: { ...DEFAULTS, cooldown }, ride: 150 }), times = [];
    env.reset(SEED);
    const { hero } = env.game, take = hero.tryJump.bind(hero);
    let step = 0;
    hero.tryJump = (...args) => { step++; const jumped = take(...args); if (jumped) times.push(step / 60); return jumped; };
    let most = 0;
    while (!env.over) { env.step([3, 1, 1]); most = Math.max(most, env.seen[26]); }
    return { gaps: times.slice(1).map((t, i) => t - times[i]), most };
  };
  const usual = gaps(2), long = gaps(4), none = gaps(0);
  assert.ok(usual.gaps.length >= 3 && usual.gaps.every((g) => g > 1.99), `${usual.gaps}`);
  assert.ok(long.gaps.length >= 1 && long.gaps.every((g) => g > 3.99), `${long.gaps}`);
  assert.ok(none.gaps.some((g) => g < 1.9), `${none.gaps}`);
  assert.ok(usual.most > 0.9 && none.most === 0);
});

test('a ride from training comes out the same in the full game', () => {
  const { recording, ...ride } = playRide(new GlideEnv({ ride: 250 }), SEED, restless(new Random(5)), { record: true, yaw: 1 });
  assert.ok(ride.tricks + ride.bails > 5, 'the ride has enough going on');
  // What is kept has to survive being saved.
  const { replay, game } = watch(JSON.parse(JSON.stringify(recording)));
  const landed = {};
  let bails = 0, frames = 0;
  game.tricks.onLanded = ({ names }) => { for (const n of names) landed[n] = (landed[n] ?? 0) + 1; };
  game.tricks.onBail = () => { bails++; };
  // An uneven frame rate, as on a real screen.
  for (; !replay.over && frames < 2000; frames++) game.scene.advance(frames % 5 ? 1 / 75 : 1 / 40);
  assert.ok(replay.over);
  assert.ok(replay.drift < 0.002, `never more than a rounding error apart, but was ${replay.drift} m`);
  assert.deepEqual({ landed, bails }, { landed: ride.landed, bails: ride.bails });
});

test('a replay at 16 times the speed, and with other settings, is still the same ride', () => {
  const env = new GlideEnv({ settings: { ...DEFAULTS, cooldown: 0.5 }, ride: 250 });
  const { recording, ...ride } = playRide(env, SEED, restless(new Random(5)), { record: true, yaw: 1 });
  const { replay, game } = watch(JSON.parse(JSON.stringify(recording)));
  let bails = 0, frames = 0;
  game.tricks.onBail = () => { bails++; };
  game.scene.timeScale = 16;
  game.scene.maxSubSteps = 96;
  for (; !replay.over && frames < 300; frames++) game.scene.advance(frames % 5 ? 1 / 60 : 1 / 20);
  assert.ok(replay.over && frames < 100, `${frames} frames`);
  assert.ok(replay.drift < 0.002, `${replay.drift} m apart`);
  assert.equal(bails, ride.bails);
});

test('a replay can jump to any moment and finds its way back to the recording', () => {
  const { recording } = playRide(new GlideEnv({ ride: 120 }), SEED, restless(new Random(8)), { record: true });
  const { replay, game } = watch(recording);
  for (const n of [90, 20]) {
    replay.seek(n);
    for (let i = 0; i < 10 * STEPS; i++) game.scene.advance(1 / 60);
    const o = replay.pilot.count * KEPT, p = game.hero.body.position;
    assert.ok(Math.abs(replay.pilot.count - n - 10) <= 1);
    assert.ok(Math.hypot(p.x - recording.states[o], p.z - recording.states[o + 2]) < 5, 'close to where the recording was');
  }
});

test('the agent sees nothing that tells one compass direction from another', () => {
  // The same bowl of land around the player, turned: what it sees may not change.
  const views = [0, 1.1, 2.9].map((turned) => {
    const env = new GlideEnv();
    env.reset(SEED);
    const { game, pilot } = env, { terrain } = game.scene, { hero } = game, p = hero.body.position, [x, z] = [p.x, p.z];
    const c = Math.cos(turned), s = Math.sin(turned);
    terrain.heightAt = (wx, wz) => { const dx = wx - x, dz = wz - z, u = dx * c - dz * s, v = dx * s + dz * c; return p.y - 1 + 0.3 * u - 0.1 * v + 0.004 * u * v; };
    game.landmarks.solids = game.kiosks.solids = () => {};
    hero.yaw = 0.7 + turned;
    // Turning by yaw moves -Z toward -X.
    const vx = -5, vz = -9;
    hero.body.velocity.set(vx * c + vz * s, 1, -vx * s + vz * c);
    return [...observe(game, pilot, new Float32Array(SEEN))];
  });
  for (const v of views.slice(1)) for (let i = 0; i < SEEN; i++) near(v[i], views[0][i], 1e-4, `number ${i}`);
});

test('what the agent sees stays complete and within reach', () => {
  const env = new GlideEnv({ ride: 200 }), choose = restless(new Random(3));
  for (const seed of [SEED, 1234]) {
    env.reset(seed);
    while (!env.over) {
      env.step(choose());
      for (const v of env.seen) assert.ok(Number.isFinite(v) && Math.abs(v) < 12, `saw ${v}`);
    }
  }
});

test('an agent survives being saved, and picks by its odds', () => {
  const random = new Random(4), policy = new Policy();
  policy.init(() => random.next());
  for (let i = 0; i < policy.actor.count; i++) policy.weights[i] *= 3;
  const copy = Policy.from(JSON.parse(JSON.stringify(policy)));
  assert.deepEqual([...copy.data], [...policy.data]);
  assert.deepEqual([...decode(encode(new Float32Array([1.5, -2, 1e-9])))], [...new Float32Array([1.5, -2, 1e-9])]);
  assert.throws(() => Policy.from({ ...policy.toJSON(), seen: SEEN + 1 }), /different version/);

  const seen = Float32Array.from({ length: SEEN }, () => random.range(-1, 1)), odds = [...policy.odds(policy.scale(seen))], counts = odds.map(() => 0), action = [0, 0, 0];
  for (let list = 0, at = 0; list < CHOICES.length; at += CHOICES[list++]) near(odds.slice(at, at + CHOICES[list]).reduce((a, b) => a + b), 1, 1e-9, 'odds add up');
  for (let i = 0; i < 6000; i++) {
    policy.pick(policy.scale(seen), action, () => random.next());
    for (let list = 0, at = 0; list < CHOICES.length; at += CHOICES[list++]) counts[at + action[list]]++;
  }
  for (const [i, odd] of odds.entries()) near(counts[i] / 6000, odd, 0.03, `how often choice ${i} was picked`);
});

/** A learner with a handful of decisions made up on the spot. */
function smallLearner(settings = {}) {
  const random = new Random(9), policy = new Policy();
  policy.init(() => random.next());
  for (let i = 0; i < policy.actor.count; i++) policy.weights[i] *= 2;
  const learner = new Learner({ policy, gradients: new Float32Array(policy.size), rides: 1, seed: 1, settings: { ...SETTINGS, span: 12, ...settings } });
  learner.collect();
  for (let i = 0; i < learner.count; i++) { learner.logs[i] += random.range(-0.1, 0.1); learner.gains[i] = random.range(-1, 1); learner.goals[i] = random.range(-1, 1); }
  return learner;
}

test('the gradients match the slope of the loss', () => {
  const learner = smallLearner(), { policy, settings: { clip, curiosity, valueWeight } } = learner;
  const loss = () => {
    let sum = 0;
    for (let i = 0; i < learner.count; i++) {
      const odds = policy.odds(learner.seen, i * SEEN);
      let log = 0, entropy = 0;
      for (let list = 0, at = 0; list < CHOICES.length; at += CHOICES[list++]) {
        log += Math.log(odds[at + learner.actions[i * CHOICES.length + list]]);
        for (let k = at; k < at + CHOICES[list]; k++) entropy -= odds[k] * Math.log(odds[k]);
      }
      const ratio = Math.exp(log - learner.logs[i]), gain = learner.gains[i], miss = policy.value(learner.seen, i * SEEN) - learner.goals[i];
      sum += -Math.min(ratio * gain, Math.min(Math.max(ratio, 1 - clip), 1 + clip) * gain) - curiosity * entropy + valueWeight * miss * miss;
    }
    return sum;
  };
  learner.learn({ part: 0, parts: 1, mean: 0, spread: 1 });
  const { weights } = policy, random = new Random(2);
  let checked = 0;
  for (let n = 0; n < 60; n++) {
    const i = Math.floor(random.next() * policy.size), kept = weights[i], e = 1e-2;
    weights[i] = kept + e;
    const up = loss(), high = weights[i];
    weights[i] = kept - e;
    const slope = (up - loss()) / (high - weights[i]);
    weights[i] = kept;
    near(learner.gradients[i], slope, 1e-3 + Math.abs(slope) * 0.02, `weight ${i}`);
    if (Math.abs(slope) > 1e-2) checked++;
  }
  assert.ok(checked > 15, `enough weights that matter, but only ${checked}`);
});

test('gains look ahead over the whole ride and do not leak into the next one', () => {
  const learner = smallLearner({ span: 40 }), { policy, envs: [env], settings: { discount, trace, pointScale } } = learner;
  // Ends the ride after 15 of the next 40 decisions.
  env.count = env.ride - 15;
  let before = null;
  const begin = learner._begin.bind(learner);
  learner._begin = (e) => { before = policy.value(policy.scale(e.seen)); begin(e); };
  learner.collect();
  const last = policy.value(policy.scale(env.seen));
  const expected = (i, end, after) => {
    let sum = 0;
    for (let k = i, weight = 1; k <= end; k++, weight *= discount * trace) sum += weight * (learner.points[k] + discount * (k === end ? after : learner.values[k + 1]) - learner.values[k]);
    return sum;
  };
  for (const i of [0, 7, 14]) near(learner.gains[i], expected(i, 14, before), 1e-5, `decision ${i} of the ride that ended`);
  for (const i of [15, 30, 39]) near(learner.gains[i], expected(i, 39, last), 1e-5, `decision ${i} of the next ride`);
  assert.ok(Math.abs(learner.points[0]) <= 1.5 * 150 * DECISION_TIME * pointScale, 'points are brought to a small size');
  assert.ok(env.seed >= TEST_LANDS, 'it never trains on the test lands');
});

test('the scales of what was seen add up over many rounds', () => {
  const random = new Random(6), scales = new Scales(), all = [], policy = new Policy();
  for (const size of [50, 7, 120]) {
    const sum = new Float64Array(SEEN), squares = new Float64Array(SEEN);
    for (let n = 0; n < size; n++) for (let i = 0; i < SEEN; i++) { const v = random.range(-1, 3) * (i + 1); sum[i] += v; squares[i] += v * v; if (i === 4) all.push(v); }
    scales.add(size, { sum, squares });
  }
  scales.write(policy);
  const mean = all.reduce((a, b) => a + b) / all.length;
  near(policy.mean[4], mean, 1e-4, 'average');
  near(policy.spread[4], Math.sqrt(all.reduce((a, b) => a + (b - mean) ** 2, 0) / all.length), 1e-4, 'spread');
});

test('it learns: decisions that paid off become likelier', () => {
  // A tiny lesson with a known answer: whatever it sees, lean forward and leave the tricks.
  const learner = smallLearner({ span: 256, curiosity: 0 }), { policy } = learner, adam = new Adam(policy.size), n = CHOICES.length;
  const right = () => { let sum = 0; for (let i = 0; i < 40; i++) { const odds = policy.odds(learner.seen, i * SEEN); sum += odds[CHOICES[0] + 2] * odds[CHOICES[0] + CHOICES[1]]; } return sum / 40; };
  // From even odds, so that there is something to learn.
  policy.weights.fill(0, policy.actor.count - CHOICES.reduce((a, b) => a + b), policy.actor.count);
  const before = right();
  const random = new Random(12), action = [0, 0, 0];
  for (let round = 0; round < 25; round++) {
    for (let i = 0; i < learner.count; i++) {
      learner.logs[i] = policy.pick(learner.seen, action, () => random.next(), i * SEEN);
      for (let k = 0; k < n; k++) learner.actions[i * n + k] = action[k];
      learner.gains[i] = (action[1] === 2 ? 1 : -1) + (action[2] === 0 ? 1 : -1);
      learner.goals[i] = 0;
    }
    for (let epoch = 0; epoch < 3; epoch++) {
      const { count } = learner.learn({ part: 0, parts: 1, mean: 0, spread: 1 });
      adam.step(policy.weights, learner.gradients.map((g) => g / count), 3e-3);
    }
  }
  assert.ok(right() > 0.8 && before < 0.3, `from ${before.toFixed(2)} to ${right().toFixed(2)}`);
});
