// The agent's brain: two small neural networks, one that picks actions and one that judges how well things are going.
// Plain arrays and loops, so it runs the same in Node and in the browser.
import { CHOICES, HABITS, SEEN } from './pilot.js';

const HIDDEN = [64, 64];
const OUTPUTS = CHOICES.reduce((a, b) => a + b);

/** Layers of weights and biases that live in a stretch of one long array, with tanh between them. */
class Net {
  constructor(sizes, offset) {
    this.sizes = sizes;
    this.offset = offset;
    this.count = 0;
    this.layers = [];
    for (let l = 1; l < sizes.length; l++) {
      this.layers.push({ rows: sizes[l], cols: sizes[l - 1], at: offset + this.count });
      this.count += sizes[l] * (sizes[l - 1] + 1);
    }
    this.values = sizes.map((n) => new Float64Array(n));
    this.errors = sizes.map((n) => new Float64Array(n));
  }

  init(weights, normal, lastScale) {
    for (const [l, { rows, cols, at }] of this.layers.entries()) {
      const scale = (l === this.layers.length - 1 ? lastScale : 1) / Math.sqrt(cols);
      for (let i = 0; i < rows * cols; i++) weights[at + i] = normal() * scale;
      weights.fill(0, at + rows * cols, at + rows * (cols + 1));
    }
  }

  /** Runs the net on `input[start...]` and returns its last layer, which the next call overwrites. */
  forward(weights, input, start = 0) {
    const { values, layers } = this, first = values[0];
    for (let i = 0; i < first.length; i++) first[i] = input[start + i];
    for (let l = 0; l < layers.length; l++) {
      const { rows, cols, at } = layers[l], x = values[l], y = values[l + 1], bias = at + rows * cols, last = l === layers.length - 1;
      // Four sums side by side: a processor can work on those at the same time, but not on one long sum.
      const even = cols - (cols & 3);
      for (let r = 0, w = at; r < rows; r++, w += cols) {
        let a = weights[bias + r], b = 0, d = 0, e = 0;
        for (let c = 0; c < even; c += 4) {
          a += weights[w + c] * x[c];
          b += weights[w + c + 1] * x[c + 1];
          d += weights[w + c + 2] * x[c + 2];
          e += weights[w + c + 3] * x[c + 3];
        }
        for (let c = even; c < cols; c++) a += weights[w + c] * x[c];
        const sum = a + b + d + e;
        y[r] = last ? sum : Math.tanh(sum);
      }
    }
    return values[layers.length];
  }

  /** Adds to `gradients` what the last `forward` contributes, given the slope of the loss for each output in `this.slopes`. */
  backward(weights, gradients) {
    const { values, errors, layers } = this;
    for (let l = layers.length - 1; l >= 0; l--) {
      const { rows, cols, at } = layers[l], x = values[l], error = errors[l + 1], below = errors[l], bias = at + rows * cols;
      if (l > 0) below.fill(0);
      for (let r = 0; r < rows; r++) {
        const e = error[r], w = at + r * cols;
        if (e === 0) continue;
        gradients[bias + r] += e;
        if (l > 0) {
          for (let c = 0; c < cols; c++) {
            gradients[w + c] += e * x[c];
            below[c] += e * weights[w + c];
          }
        } else {
          for (let c = 0; c < cols; c++) gradients[w + c] += e * x[c];
        }
      }
      if (l > 0) for (let c = 0; c < cols; c++) below[c] *= 1 - x[c] * x[c];
    }
  }

  get slopes() { return this.errors[this.layers.length]; }
}

/**
 * All numbers sit in `data`: the weights of both nets, then the average and the spread of everything seen so far, which
 * bring the inputs to a common scale. Give it a shared buffer and several threads can use the same agent.
 */
export class Policy {
  constructor(buffer = null) {
    this.actor = new Net([SEEN, ...HIDDEN, OUTPUTS], 0);
    this.critic = new Net([SEEN, ...HIDDEN, 1], this.actor.count);
    this.size = this.actor.count + this.critic.count;
    this.data = buffer ? new Float32Array(buffer) : new Float32Array(this.size + 2 * SEEN);
    this.weights = this.data.subarray(0, this.size);
    this.mean = this.data.subarray(this.size, this.size + SEEN);
    this.spread = this.data.subarray(this.size + SEEN);
    if (!buffer) this.spread.fill(1);
    this.chances = new Float64Array(OUTPUTS);
    this._scaled = new Float32Array(SEEN);
  }

  static bytes() { const p = new Policy(); return p.data.byteLength; }

  init(random) {
    const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
    // At first what it sees hardly matters, so that it tries everything everywhere.
    this.actor.init(this.weights, normal, 0.01);
    this.weights.set(HABITS.flat(), this.actor.count - OUTPUTS);
    this.critic.init(this.weights, normal, 1);
    this.mean.fill(0);
    this.spread.fill(1);
  }

  /** Brings what was seen to the scale that the nets expect. */
  scale(seen, out = this._scaled, start = 0) {
    for (let i = 0; i < SEEN; i++) {
      const v = (seen[i] - this.mean[i]) / this.spread[i];
      out[start + i] = v > 5 ? 5 : v < -5 ? -5 : v;
    }
    return out;
  }

  /** Fills `chances` with the odds of every choice, list after list. */
  odds(scaled, start = 0) {
    const logits = this.actor.forward(this.weights, scaled, start), { chances } = this;
    for (let list = 0, at = 0; list < CHOICES.length; at += CHOICES[list++]) {
      const n = CHOICES[list];
      let top = -Infinity, sum = 0;
      for (let i = at; i < at + n; i++) if (logits[i] > top) top = logits[i];
      for (let i = at; i < at + n; i++) sum += chances[i] = Math.exp(logits[i] - top);
      for (let i = at; i < at + n; i++) chances[i] /= sum;
    }
    return chances;
  }

  /** Picks an action by its odds, or the likeliest one when there is no `random`. Returns the log of its odds. */
  pick(scaled, action, random = null, start = 0) {
    const chances = this.odds(scaled, start);
    let log = 0;
    for (let list = 0, at = 0; list < CHOICES.length; at += CHOICES[list++]) {
      const n = CHOICES[list];
      let best = 0;
      if (random) {
        let left = random();
        while (best < n - 1 && (left -= chances[at + best]) > 0) best++;
      } else {
        for (let i = 1; i < n; i++) if (chances[at + i] > chances[at + best]) best = i;
      }
      action[list] = best;
      log += Math.log(chances[at + best] + 1e-12);
    }
    return log;
  }

  value(scaled, start = 0) { return this.critic.forward(this.weights, scaled, start)[0]; }

  /** The trained agent at play: the likeliest action for what it sees. */
  act(seen) {
    const action = [0, 0, 0];
    this.pick(this.scale(seen), action);
    return action;
  }

  toJSON() { return { version: 1, seen: SEEN, hidden: HIDDEN, choices: CHOICES, data: encode(this.data) }; }

  static from(json) {
    if (json.version !== 1 || json.seen !== SEEN || `${json.hidden}` !== `${HIDDEN}` || `${json.choices}` !== `${CHOICES}`) {
      throw new Error('This agent was trained with a different version of the environment.');
    }
    const p = new Policy();
    p.data.set(decode(json.data));
    return p;
  }
}

/** Numbers as text, four bytes each. */
export function encode(floats) {
  const bytes = new Uint8Array(floats.buffer, floats.byteOffset, floats.byteLength);
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export function decode(text) {
  const raw = atob(text), bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}
