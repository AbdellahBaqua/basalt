import { Component } from '../core/component.js';
import { Quat } from '../math/quat.js';

/**
 * Keyframes for a set of nodes.
 * Each track is `{ node, path: 'position'|'rotation'|'scale', times, values, interpolation: 'LINEAR'|'STEP'|'CUBICSPLINE' }`.
 */
export class AnimationClip {
  constructor(name, tracks) {
    this.name = name;
    this.tracks = tracks;
    this.duration = tracks.reduce((d, t) => Math.max(d, t.times.at(-1)), 0);
  }
}

/** Plays animation clips on an entity hierarchy, with cross-fades. */
export class Animator extends Component {
  /** @param {{clips: AnimationClip[], targets: Map<any, import('../core/entity.js').Entity>}} options `targets` maps track nodes to entities. */
  constructor({ clips, targets }) {
    super();
    this.clips = clips;
    this.targets = targets;
    this.speed = 1;
    this._playing = [];
  }

  get current() { return this._playing.at(-1)?.clip.name ?? null; }

  /** Starts a clip, fading from whatever is playing over `fade` seconds. Asking for the current clip does nothing. */
  play(name, { fade = 0.25, loop = true, speed = 1 } = {}) {
    if (this.current === name) return;
    const clip = this.clips.find((c) => c.name === name);
    if (!clip) throw new Error(`No animation called "${name}" (available: ${this.clips.map((c) => c.name).join(', ') || 'none'})`);
    this._playing.push({ clip, time: 0, loop, speed, fade: this._playing.length ? fade : 0, age: 0 });
  }

  stop() { this._playing.length = 0; }

  onUpdate(dt) {
    if (!this._playing.length) return;
    for (const p of this._playing) {
      p.age += dt;
      p.time += dt * p.speed * this.speed;
      const d = p.clip.duration;
      if (p.loop && d > 0) p.time = ((p.time % d) + d) % d;
      else p.time = Math.min(Math.max(p.time, 0), d);
    }
    // Once the newest clip has faded in fully, everything under it is hidden.
    const last = this._playing.at(-1);
    if (last.age >= last.fade) this._playing = [last];
    this._playing.forEach((p, i) => {
      const weight = i === 0 || p.fade <= 0 ? 1 : Math.min(1, p.age / p.fade);
      for (const track of p.clip.tracks) {
        const target = this.targets.get(track.node);
        if (target) applyTrack(track, p.time, weight, target[track.path]);
      }
    });
  }
}

const value = [0, 0, 0, 0];
const q = new Quat();

function applyTrack(track, time, weight, target) {
  sampleTrack(track, time, value);
  if (track.path === 'rotation') {
    q.set(value[0], value[1], value[2], value[3]).normalize();
    if (weight >= 1) target.copy(q);
    else target.slerp(q, weight);
  } else {
    target.x += (value[0] - target.x) * weight;
    target.y += (value[1] - target.y) * weight;
    target.z += (value[2] - target.z) * weight;
  }
}

/** Writes the track's value at `time` into `out`. */
export function sampleTrack({ path, times, values, interpolation }, time, out) {
  const size = path === 'rotation' ? 4 : 3, cubic = interpolation === 'CUBICSPLINE';
  const stride = cubic ? size * 3 : size, first = cubic ? size : 0;
  let lo = 0, hi = times.length - 1;
  if (time <= times[0]) hi = 0;
  else if (time >= times[hi]) lo = hi;
  else {
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= time) lo = mid;
      else hi = mid;
    }
  }
  const a = lo * stride + first, b = hi * stride + first;
  if (lo === hi || interpolation === 'STEP') {
    for (let i = 0; i < size; i++) out[i] = values[a + i];
    return out;
  }
  const span = times[hi] - times[lo], t = (time - times[lo]) / span;
  if (cubic) {
    // Each key stores an in-tangent, the value, and an out-tangent.
    const t2 = t * t, t3 = t2 * t;
    for (let i = 0; i < size; i++) {
      out[i] = (2 * t3 - 3 * t2 + 1) * values[a + i] + (t3 - 2 * t2 + t) * span * values[a + size + i] +
        (-2 * t3 + 3 * t2) * values[b + i] + (t3 - t2) * span * values[b - size + i];
    }
    return out;
  }
  if (path === 'rotation') {
    qa.set(values[a], values[a + 1], values[a + 2], values[a + 3]);
    qb.set(values[b], values[b + 1], values[b + 2], values[b + 3]);
    qa.slerp(qb, t);
    out[0] = qa.x; out[1] = qa.y; out[2] = qa.z; out[3] = qa.w;
    return out;
  }
  for (let i = 0; i < size; i++) out[i] = values[a + i] + (values[b + i] - values[a + i]) * t;
  return out;
}
const qa = new Quat();
const qb = new Quat();
