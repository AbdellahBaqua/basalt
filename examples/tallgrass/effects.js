import { Component, Light, MeshRenderer, ParticleEmitter, Vec3 } from '../../src/index.js';
import { WIND } from './looks.js';

/** Adds one child entity per mesh of a model from looks.js. */
export function dress(entity, meshes, { castShadow = true } = {}) {
  for (const { geometry, material } of meshes) {
    entity.scene.create({ parent: entity, components: [new MeshRenderer({ geometry, material, castShadow })] });
  }
  return entity;
}

/** Particles and flashes that anything in the game can set off at any place. */
export class Effects extends Component {
  onAttach() {
    const make = (options) => this.scene.create({ parent: this.entity, components: [new ParticleEmitter({ rate: 0, ...options })] }).get(ParticleEmitter);
    this._straw = make({
      max: 400, life: [0.5, 1.3], speed: [1, 5], size: [0.03, 0.09], endSize: 0.6, spread: 0.6, gravity: [WIND[0] * 2, -7, WIND[1] * 2], drag: 1.6,
      startColor: '#c9a04c', endColor: '#8a6a2c', additive: false, opacity: 1, radius: 0.12,
    });
    this._dust = make({
      max: 160, life: [0.4, 1.1], speed: [0.4, 2.2], size: [0.12, 0.3], endSize: 3, spread: 0.5, gravity: [WIND[0], 0.2, WIND[1]], drag: 2.5,
      startColor: '#6d6248', endColor: '#857a5c', additive: false, opacity: 0.4,
    });
    this._clippings = make({
      max: 300, life: [0.35, 0.8], speed: [1.5, 5], size: [0.02, 0.055], endSize: 0.7, spread: 0.45, gravity: [0, -10, 0], drag: 1,
      startColor: '#7d9438', endColor: '#5b7024', additive: false, opacity: 1, radius: 0.25,
    });
    this._drops = make({
      max: 320, life: [0.4, 1], speed: [2, 8], size: [0.03, 0.1], endSize: 0.6, spread: 0.5, gravity: [0, -11, 0], drag: 0.8,
      startColor: '#d3e2e4', endColor: '#93b1b6', additive: false, opacity: 0.8, radius: 0.4,
    });
    this._sparks = make({ max: 120, life: [0.1, 0.35], speed: [2, 9], size: [0.015, 0.035], spread: 0.6, gravity: [0, -9, 0], startColor: '#ffd08a', endColor: '#ff7a2a', intensity: 9 });
    this._glints = make({ max: 120, life: [0.12, 0.4], speed: [2, 8], size: [0.004, 0.011], endSize: 0.3, spread: 0.7, gravity: [0, -9, 0], drag: 1.5, startColor: '#ffe2ae', endColor: '#ff8a3a', intensity: 14 });
    this._flash = make({ max: 40, life: [0.025, 0.05], speed: [1, 5], size: [0.02, 0.06], endSize: 1.4, spread: 0.2, startColor: '#ffd890', endColor: '#ff8a2c', intensity: 3 });
    this._powder = make({ max: 80, life: [0.4, 1], speed: [0.3, 1.6], size: [0.03, 0.06], endSize: 6, spread: 0.25, gravity: [WIND[0] * 0.6, 0.3, WIND[1] * 0.6], drag: 3, startColor: '#b8b4aa', additive: false, opacity: 0.22 });
    this._lamp = new Light({ color: '#ffc27a', intensity: 0, range: 9 });
    this._lampAt = this.scene.create({ parent: this.entity, components: [this._lamp] });
    this._lampFade = 20;
  }

  onUpdate(dt) { this._lamp.intensity *= Math.exp(-this._lampFade * dt); if (this._lamp.intensity < 0.05) this._lamp.intensity = 0; }

  _burst(emitter, n, at, direction) {
    if (direction) emitter.direction.copy(direction).normalize();
    emitter.burst(n, at);
  }

  straw(at, n = 24, direction = UP) { this._burst(this._straw, n, at, direction); this._burst(this._dust, Math.ceil(n / 6), at, direction); }
  dirt(at, direction = UP) { this._burst(this._dust, 6, at, direction); this._burst(this._clippings, 10, at, direction); }
  clippings(at, n, direction) { this._burst(this._clippings, n, at, direction); }
  splash(at, n, direction) { this._burst(this._drops, n, at, direction); }
  sparks(at, direction, n = 14) { this._burst(this._sparks, n, at, direction); }

  /** Sparks right in front of the eyes, so they have to be tiny. */
  glints(at, direction, n) { this._burst(this._glints, n, at, direction); }

  muzzle(at, direction) {
    this._burst(this._flash, 7, at, direction);
    this._burst(this._powder, 7, at, direction);
    this.light(at, 14, 26);
  }

  light(at, intensity, fade) {
    this._lampAt.position.copy(at);
    this._lamp.intensity = intensity;
    this._lampFade = fade;
  }
}

const UP = new Vec3(0, 1, 0);

/** Sounds, all synthesized. Every method is safe to call when there is no engine, as in the tests. */
export const sounds = {
  shot: (a) => {
    a?.noise({ frequency: 5200, to: 260, duration: 0.32, volume: 0.62, q: 0.4 });
    a?.tone({ type: 'triangle', frequency: 190, to: 42, duration: 0.18, volume: 0.6 });
    a?.noise({ frequency: 900, to: 160, duration: 0.9, volume: 0.1, delay: 0.06 });
  },
  empty: (a) => a?.noise({ frequency: 3400, filter: 'bandpass', q: 5, duration: 0.04, volume: 0.3 }),
  magazineOut: (a) => a?.noise({ frequency: 1700, filter: 'bandpass', q: 4, duration: 0.06, volume: 0.3 }),
  magazineIn: (a) => { a?.noise({ frequency: 1200, filter: 'bandpass', q: 3, duration: 0.05, volume: 0.42 }); a?.noise({ frequency: 2600, filter: 'bandpass', q: 5, duration: 0.05, volume: 0.35, delay: 0.17 }); },
  swing: (a) => a?.noise({ frequency: 500, to: 2300, filter: 'bandpass', q: 1.4, duration: 0.24, attack: 0.09, volume: 0.36 }),
  draw: (a) => a?.noise({ frequency: 3000, to: 5600, filter: 'bandpass', q: 7, duration: 0.22, attack: 0.05, volume: 0.12 }),
  slash: (a, position) => { a?.noise({ frequency: 2600, to: 700, filter: 'bandpass', q: 0.9, duration: 0.22, volume: 0.8, position }); a?.tone({ type: 'triangle', frequency: 150, to: 60, duration: 0.12, volume: 0.5, position }); },
  thud: (a, position) => { a?.noise({ frequency: 700, to: 150, duration: 0.18, volume: 0.9, position }); a?.noise({ frequency: 4200, filter: 'highpass', duration: 0.12, volume: 0.2, position }); },
  ricochet: (a, position) => a?.tone({ type: 'sine', frequency: 2600, to: 900, duration: 0.3, volume: 0.25, position }),
  // Steel on steel: a few tones that don't belong together, dying away.
  parry: (a) => {
    a?.noise({ frequency: 5200, filter: 'highpass', duration: 0.07, volume: 0.42 });
    for (const [frequency, volume, duration] of [[1870, 0.2, 0.55], [2790, 0.14, 0.7], [4130, 0.08, 0.45], [5480, 0.05, 0.3]]) a?.tone({ type: 'sine', frequency, to: frequency * 0.995, duration, attack: 0.002, volume });
  },
  block: (a) => { a?.noise({ frequency: 1600, to: 500, filter: 'bandpass', q: 1.5, duration: 0.12, volume: 0.6 }); a?.tone({ type: 'triangle', frequency: 940, to: 700, duration: 0.13, volume: 0.18 }); },
  raise: (a) => a?.noise({ frequency: 1800, to: 3200, filter: 'bandpass', q: 3, duration: 0.12, attack: 0.03, volume: 0.1 }),
  dirt: (a, position) => a?.noise({ frequency: 900, to: 200, duration: 0.16, volume: 0.5, position }),
  step: (a) => a?.noise({ frequency: 1500 + Math.random() * 900, to: 700, filter: 'bandpass', q: 0.8, duration: 0.14, attack: 0.03, volume: 0.075 }),
  land: (a, hard) => { a?.noise({ frequency: 420, to: 90, duration: 0.24, volume: 0.12 + 0.35 * hard }); a?.noise({ frequency: 2200, filter: 'bandpass', duration: 0.25, attack: 0.02, volume: 0.1 }); },
  flip: (a) => { a?.noise({ frequency: 1500, filter: 'bandpass', q: 3, duration: 0.05, volume: 0.4 }); a?.noise({ frequency: 500, to: 1500, filter: 'bandpass', q: 1.5, duration: 0.34, attack: 0.1, volume: 0.16 }); },
  catch: (a) => a?.noise({ frequency: 850, filter: 'bandpass', q: 4, duration: 0.06, volume: 0.5 }),
  landed: (a, count) => {
    for (let i = 0; i <= Math.min(count, 4); i++) a?.tone({ type: 'triangle', frequency: 392 * 1.26 ** i, duration: 0.24, delay: i * 0.07, volume: 0.14 });
    a?.noise({ frequency: 700, to: 2600, filter: 'bandpass', q: 0.7, duration: 0.5, attack: 0.12, volume: 0.24 });
  },
  bail: (a) => { a?.noise({ frequency: 1200, to: 200, duration: 0.4, volume: 0.5 }); a?.noise({ frequency: 900, filter: 'bandpass', q: 5, duration: 0.07, delay: 0.16, volume: 0.45 }); a?.noise({ frequency: 700, filter: 'bandpass', q: 5, duration: 0.07, delay: 0.34, volume: 0.3 }); },
  splash: (a, hard) => {
    a?.noise({ frequency: 1500, to: 260, duration: 0.5, attack: 0.01, volume: 0.2 + 0.6 * hard, q: 0.5 });
    a?.noise({ frequency: 3600, to: 1400, filter: 'bandpass', q: 0.8, duration: 0.8, attack: 0.05, delay: 0.05, volume: 0.1 + 0.22 * hard });
  },
  // One of the platforms in the sky. Each is higher than the one before.
  sky: (a, n) => {
    for (const [i, f] of [392, 587].entries()) a?.tone({ type: 'triangle', frequency: f * 1.26 ** (n - 1), duration: 0.3, delay: i * 0.05, volume: 0.17 });
    a?.noise({ frequency: 500, to: 3200, filter: 'bandpass', q: 0.8, duration: 0.6, attack: 0.06, volume: 0.32 });
  },
  // A crack that rolls down the mountain.
  snipe: (a, position) => {
    a?.noise({ frequency: 7000, to: 300, duration: 0.42, volume: 0.8, q: 0.4, position });
    a?.tone({ type: 'triangle', frequency: 150, to: 34, duration: 0.3, volume: 0.7, position });
    a?.noise({ frequency: 700, to: 110, duration: 1.5, volume: 0.16, delay: 0.09, position });
  },
  launch: (a, position) => {
    a?.noise({ frequency: 260, to: 1700, duration: 0.7, attack: 0.03, volume: 0.7, q: 0.6, position });
    a?.tone({ type: 'sawtooth', frequency: 90, to: 48, duration: 0.35, volume: 0.35, position });
  },
  explode: (a, position, size = 1) => {
    a?.noise({ frequency: 1900, to: 60, duration: 1.1, volume: 1.1 * size, q: 0.4, position });
    a?.tone({ type: 'triangle', frequency: 95, to: 24, duration: 0.7, volume: 0.9 * size, position });
  },
  // Something is coming. The last one means: now.
  alarm: (a, now) => a?.tone({ type: 'square', frequency: now ? 1320 : 880, duration: now ? 0.12 : 0.05, volume: now ? 0.16 : 0.09 }),
  pickup: (a) => { a?.noise({ frequency: 1500, filter: 'bandpass', q: 3, duration: 0.06, volume: 0.4 }); for (const [i, f] of [494, 740].entries()) a?.tone({ type: 'triangle', frequency: f, duration: 0.16, delay: 0.05 + i * 0.08, volume: 0.15 }); },
  // The start of a race: three low beeps and a high one.
  count: (a, go) => a?.tone({ type: 'triangle', frequency: go ? 880 : 440, duration: go ? 0.6 : 0.16, volume: 0.22 }),
  finish: (a) => { for (const [i, f] of [523, 659, 784, 1047].entries()) a?.tone({ type: 'triangle', frequency: f, duration: i === 3 ? 0.7 : 0.16, delay: i * 0.12, volume: 0.18 }); },
  click: (a, on) => a?.noise({ frequency: on ? 3100 : 2300, filter: 'bandpass', q: 6, duration: 0.03, volume: 0.35 }),
  coin: (a) => { a?.tone({ type: 'triangle', frequency: 1175, duration: 0.09, volume: 0.13 }); a?.tone({ type: 'triangle', frequency: 1568, duration: 0.2, delay: 0.07, volume: 0.13 }); },
  hurt: (a) => { a?.tone({ type: 'sawtooth', frequency: 150, to: 70, duration: 0.24, volume: 0.24 }); a?.noise({ frequency: 500, to: 120, duration: 0.2, volume: 0.6 }); },
  // A dry, rattling breath.
  growl: (a, position, pitch = 1) => {
    for (let i = 0; i < 5; i++) a?.noise({ frequency: (700 + i * 90) * pitch, filter: 'bandpass', q: 6, duration: 0.09, delay: i * 0.075, volume: 0.9 - i * 0.1, position });
    a?.tone({ type: 'sawtooth', frequency: 88 * pitch, to: 58 * pitch, duration: 0.5, attack: 0.08, volume: 0.35, position });
  },
  // Straw creaking as the arm goes back: the cue to parry.
  windup: (a, position, pitch = 1) => { for (let i = 0; i < 3; i++) a?.noise({ frequency: (520 + i * 160) * pitch, filter: 'bandpass', q: 9, duration: 0.08, delay: i * 0.06, volume: 0.9, position }); },
  lunge: (a, position) => a?.noise({ frequency: 900, to: 300, filter: 'bandpass', q: 1.2, duration: 0.25, attack: 0.05, volume: 0.8, position }),
  collapse: (a, position) => { a?.noise({ frequency: 1900, to: 300, filter: 'bandpass', q: 0.6, duration: 0.5, attack: 0.02, volume: 0.9, position }); a?.tone({ type: 'sawtooth', frequency: 120, to: 34, duration: 0.6, volume: 0.25, position }); },
  lighter: (a) => { a?.noise({ frequency: 4200, filter: 'bandpass', q: 6, duration: 0.035, volume: 0.3 }); a?.noise({ frequency: 2600, to: 700, filter: 'bandpass', duration: 0.3, attack: 0.03, delay: 0.05, volume: 0.13 }); },
  lighterShut: (a) => a?.noise({ frequency: 2300, filter: 'bandpass', q: 7, duration: 0.035, volume: 0.32 }),
  inhale: (a) => a?.noise({ frequency: 1100, to: 2400, filter: 'bandpass', q: 1.2, duration: 0.8, attack: 0.35, volume: 0.07 }),
  exhale: (a) => a?.noise({ frequency: 1500, to: 420, filter: 'bandpass', q: 0.8, duration: 1.3, attack: 0.15, volume: 0.13 }),
};
