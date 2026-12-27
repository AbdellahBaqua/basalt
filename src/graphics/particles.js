import { Component } from '../core/component.js';
import { Vec3 } from '../math/vec3.js';
import { color, lerp } from '../math/util.js';

const between = (range) => (Array.isArray(range) ? lerp(range[0], range[1], Math.random()) : range);

/**
 * Emits soft round sprites from the entity's position. Particles live in world space, so they
 * trail behind a moving emitter. Options given as `[min, max]` are picked at random per particle.
 */
export class ParticleEmitter extends Component {
  constructor({
    max = 256, rate = 20, life = [0.6, 1.2], speed = [1, 2], size = [0.1, 0.2], endSize = 0,
    direction = [0, 1, 0], spread = 0.5, radius = 0, gravity = [0, 0, 0], drag = 0,
    startColor = '#ffffff', endColor = startColor, intensity = 1, opacity = 1, additive = true, inheritVelocity = 0,
  } = {}) {
    super();
    this.max = max;
    /** Particles per second; 0 for bursts only. */
    this.rate = rate;
    this.life = life;
    this.speed = speed;
    this.size = size;
    /** Final size as a fraction of the starting size. */
    this.endSize = endSize;
    this.direction = Vec3.from(direction).normalize();
    /** 0 is a straight jet, 1 is every direction. */
    this.spread = spread;
    /** Particles start anywhere within this distance of the entity. */
    this.radius = radius;
    this.gravity = Vec3.from(gravity);
    this.drag = drag;
    this.startColor = color(startColor);
    this.endColor = color(endColor);
    this.intensity = intensity;
    this.opacity = opacity;
    /** Additive particles glow; the others cover what is behind them. */
    this.additive = additive;
    /** Fraction of the emitter's own velocity passed on to its particles. */
    this.inheritVelocity = inheritVelocity;

    this.count = 0;
    /** Per particle: position 3, velocity 3, age, lifetime, size. */
    this.data = new Float32Array(max * STRIDE);
    this._owed = 0;
    this._last = null;
    this._velocity = new Vec3();
  }

  /** Emits `n` particles at once, at the entity or at a given world position. */
  burst(n, position = this.entity.getWorldPosition(tmp)) {
    for (let i = 0; i < n; i++) this._spawn(position);
  }

  onUpdate(dt) {
    const d = this.data, drag = 1 / (1 + this.drag * dt), g = this.gravity;
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE;
      d[o + 6] += dt;
      if (d[o + 6] >= d[o + 7]) {
        // Fill the hole with the last live particle and look at this slot again.
        this.count--;
        d.copyWithin(o, this.count * STRIDE, this.count * STRIDE + STRIDE);
        i--;
        continue;
      }
      d[o + 3] = (d[o + 3] + g.x * dt) * drag;
      d[o + 4] = (d[o + 4] + g.y * dt) * drag;
      d[o + 5] = (d[o + 5] + g.z * dt) * drag;
      d[o] += d[o + 3] * dt;
      d[o + 1] += d[o + 4] * dt;
      d[o + 2] += d[o + 5] * dt;
    }

    const here = this.entity.getWorldPosition(tmp);
    if (this._last && dt > 0) this._velocity.subVectors(here, this._last).scale(1 / dt);
    this._last = (this._last ?? new Vec3()).copy(here);
    this._owed += this.rate * dt;
    while (this._owed >= 1) {
      this._owed--;
      this._spawn(here);
    }
  }

  _spawn(position) {
    if (this.count >= this.max) return;
    const d = this.data, o = this.count++ * STRIDE;
    const r = randomDirection(dir), speed = between(this.speed);
    d[o] = position.x + r.x * this.radius * Math.random();
    d[o + 1] = position.y + r.y * this.radius * Math.random();
    d[o + 2] = position.z + r.z * this.radius * Math.random();
    randomDirection(dir).lerp(this.direction, 1 - this.spread).normalize();
    d[o + 3] = dir.x * speed + this._velocity.x * this.inheritVelocity;
    d[o + 4] = dir.y * speed + this._velocity.y * this.inheritVelocity;
    d[o + 5] = dir.z * speed + this._velocity.z * this.inheritVelocity;
    d[o + 6] = 0;
    d[o + 7] = between(this.life);
    d[o + 8] = between(this.size);
  }

  /**
   * Appends 8 floats per particle, for the renderer: position, size, premultiplied color, coverage.
   * `daylight` dims those that don't glow by themselves.
   */
  write(target, offset, daylight = 1) {
    const d = this.data, a = this.startColor, b = this.endColor, strength = this.additive ? this.intensity : this.intensity * daylight;
    for (let i = 0; i < this.count; i++) {
      const o = i * STRIDE, t = d[o + 6] / d[o + 7];
      const fade = Math.min(1, t * 10) * (1 - t * t) * this.opacity, light = fade * strength;
      target[offset] = d[o];
      target[offset + 1] = d[o + 1];
      target[offset + 2] = d[o + 2];
      target[offset + 3] = d[o + 8] * lerp(1, this.endSize, t);
      target[offset + 4] = lerp(a[0], b[0], t) * light;
      target[offset + 5] = lerp(a[1], b[1], t) * light;
      target[offset + 6] = lerp(a[2], b[2], t) * light;
      target[offset + 7] = this.additive ? 0 : fade;
      offset += 8;
    }
    return offset;
  }
}

const STRIDE = 9;
const tmp = new Vec3();
const dir = new Vec3();

function randomDirection(v) {
  const z = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, r = Math.sqrt(1 - z * z);
  return v.set(r * Math.cos(a), r * Math.sin(a), z);
}
