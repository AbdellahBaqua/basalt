// PPO, "proximal policy optimization": play for a while, see which decisions turned out better than expected, make those
// a little likelier, and repeat. This file holds what one thread does; train.mjs leads the threads.
import { Random } from '../src/index.js';
import { GlideEnv, RIDE } from './env.js';
import { CHOICES, SEEN } from './pilot.js';
import { Policy } from './policy.js';

export const SETTINGS = {
  /** Rides going on at once, over all threads. */
  rides: 32,
  /** Decisions taken in each ride between two rounds of learning. */
  span: 256,
  /** Times each round's decisions are gone through, and how many are looked at before each change to the weights. */
  epochs: 4, batch: 2048,
  /** How much the points of the next moments count: 0.99 looks about 10 seconds ahead. */
  discount: 0.99, trace: 0.95,
  /** How far one round may move the odds. */
  clip: 0.2,
  rate: 3e-4,
  /** A small prize for keeping several options open, so that it goes on trying things. */
  curiosity: 0.006,
  valueWeight: 0.5, maxGradient: 0.5,
  /** Stops a round early when the agent has changed this much. */
  maxShift: 0.02,
  /** Brings the points to a size that suits the nets. It changes nothing about what is good or bad. */
  pointScale: 0.01,
};

/** Lands with a number below this are only used for tests: the agent never trains on them. */
export const TEST_LANDS = 1000;

/** One thread's share of the rides, and of the learning. */
export class Learner {
  constructor({ policy, gradients, rides, seed, settings = SETTINGS }) {
    Object.assign(this, { policy, gradients, settings });
    this.random = new Random(seed);
    const n = rides * settings.span;
    this.count = n;
    this.seen = new Float32Array(n * SEEN);
    this.actions = new Uint8Array(n * CHOICES.length);
    this.logs = new Float32Array(n);
    this.values = new Float32Array(n);
    this.points = new Float32Array(n);
    this.gains = new Float32Array(n);
    this.goals = new Float32Array(n);
    this.order = Uint32Array.from({ length: n }, (_, i) => i);
    this.raw = { sum: new Float64Array(SEEN), squares: new Float64Array(SEEN) };
    this.envs = Array.from({ length: rides }, () => new GlideEnv());
    for (const env of this.envs) {
      this._begin(env);
      // Not all in step with each other, so that every round holds beginnings, middles and ends.
      env.count = Math.floor(this.random.next() * RIDE);
      env.skipped = env.count;
    }
  }

  /** A new land, and looking any way at all: finding the way down is part of the job. */
  _begin(env) {
    env.reset(TEST_LANDS + Math.floor(this.random.next() * 1e9), this.random.range(0, Math.PI * 2));
    env.skipped = 0;
  }

  /** Plays `span` decisions of every ride with the agent as it is now. */
  collect() {
    const { policy, settings: { span, discount, trace, pointScale }, raw } = this, next = () => this.random.next(), action = [0, 0, 0], finished = [];
    raw.sum.fill(0);
    raw.squares.fill(0);
    let total = 0;
    for (const [r, env] of this.envs.entries()) {
      const from = r * span;
      const ends = [];
      for (let i = from; i < from + span; i++) {
        const { seen } = env;
        for (let k = 0; k < SEEN; k++) { raw.sum[k] += seen[k]; raw.squares[k] += seen[k] * seen[k]; }
        policy.scale(seen, this.seen, i * SEEN);
        this.logs[i] = policy.pick(this.seen, action, next, i * SEEN);
        this.values[i] = policy.value(this.seen, i * SEEN);
        for (let k = 0; k < action.length; k++) this.actions[i * action.length + k] = action[k];
        const points = env.step(action);
        total += points;
        this.points[i] = points * pointScale;
        // A ride that is over is only cut short: what was still to come is estimated, not counted as nothing.
        if (env.over || i === from + span - 1) ends.push([i, policy.value(policy.scale(env.seen))]);
        if (env.over) {
          if (!env.skipped) finished.push(env.summary());
          this._begin(env);
        }
      }
      // How much better each decision turned out than expected, looking ahead from the end.
      let gain = 0, after = 0, end = ends.pop();
      for (let i = from + span - 1; i >= from; i--) {
        if (end && i === end[0]) { gain = 0; after = end[1]; end = ends.pop(); }
        const surprise = this.points[i] + discount * after - this.values[i];
        gain = surprise + discount * trace * gain;
        this.gains[i] = gain;
        this.goals[i] = gain + this.values[i];
        after = this.values[i];
      }
    }
    let sum = 0, squares = 0;
    for (const g of this.gains) { sum += g; squares += g * g; }
    return { count: this.count, points: total, gains: { sum, squares }, raw, finished };
  }

  shuffle() {
    const { order, random } = this;
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(random.next() * (i + 1)), t = order[i];
      order[i] = order[j];
      order[j] = t;
    }
  }

  /** Works out how the weights should change for part `part` of `parts`, for the main thread to add up. */
  learn({ part, parts, mean, spread }) {
    const { policy, gradients, order, settings: { clip, curiosity, valueWeight } } = this, { actor, critic, weights } = policy, lists = CHOICES.length;
    gradients.fill(0);
    const from = Math.floor((order.length * part) / parts), to = Math.floor((order.length * (part + 1)) / parts);
    let shift = 0, spreadOfOdds = 0, wrong = 0;
    for (let n = from; n < to; n++) {
      const i = order[n], start = i * SEEN, chances = policy.odds(this.seen, start), slopes = actor.slopes;
      let log = 0;
      for (let list = 0, at = 0; list < lists; at += CHOICES[list++]) log += Math.log(chances[at + this.actions[i * lists + list]] + 1e-12);
      const ratio = Math.exp(log - this.logs[i]), gain = (this.gains[i] - mean) / spread;
      // Past the clip in the direction that the gain pushes, there is nothing more to win.
      const pull = (gain > 0 && ratio > 1 + clip) || (gain < 0 && ratio < 1 - clip) ? 0 : -gain * ratio;
      for (let list = 0, at = 0; list < lists; at += CHOICES[list++]) {
        const chosen = at + this.actions[i * lists + list], end = at + CHOICES[list];
        let entropy = 0;
        for (let k = at; k < end; k++) entropy -= chances[k] * Math.log(chances[k] + 1e-12);
        spreadOfOdds += entropy;
        for (let k = at; k < end; k++) slopes[k] = pull * ((k === chosen ? 1 : 0) - chances[k]) + curiosity * chances[k] * (Math.log(chances[k] + 1e-12) + entropy);
      }
      actor.backward(weights, gradients);
      const miss = policy.value(this.seen, start) - this.goals[i];
      critic.slopes[0] = 2 * valueWeight * miss;
      critic.backward(weights, gradients);
      shift += ratio - 1 - (log - this.logs[i]);
      wrong += miss * miss;
    }
    return { count: to - from, shift, entropy: spreadOfOdds, wrong };
  }
}

/** The optimizer: every weight gets its own step size, from how steady its gradient has been. */
export class Adam {
  constructor(size) {
    this.mean = new Float32Array(size);
    this.square = new Float32Array(size);
    this.time = 0;
  }

  step(weights, gradients, rate) {
    const { mean, square } = this, t = ++this.time, a = 1 - 0.9 ** t, b = 1 - 0.999 ** t;
    for (let i = 0; i < weights.length; i++) {
      const g = gradients[i];
      mean[i] = 0.9 * mean[i] + 0.1 * g;
      square[i] = 0.999 * square[i] + 0.001 * g * g;
      weights[i] -= (rate * (mean[i] / a)) / (Math.sqrt(square[i] / b) + 1e-5);
    }
  }
}

/** Keeps the average and spread of everything seen, over the whole training. */
export class Scales {
  constructor() {
    this.count = 0;
    this.mean = new Float64Array(SEEN);
    this.m2 = new Float64Array(SEEN);
  }

  add(count, { sum, squares }) {
    const total = this.count + count;
    for (let i = 0; i < SEEN; i++) {
      const mean = sum[i] / count, m2 = Math.max(0, squares[i] - sum[i] * mean), d = mean - this.mean[i];
      this.m2[i] += m2 + (d * d * this.count * count) / total;
      this.mean[i] += (d * count) / total;
    }
    this.count = total;
  }

  write(policy) {
    for (let i = 0; i < SEEN; i++) {
      policy.mean[i] = this.mean[i];
      policy.spread[i] = Math.max(Math.sqrt(this.m2[i] / this.count), 0.02);
    }
  }
}
