import { Component, MeshRenderer, RAD2DEG, clamp } from '../../src/index.js';
import * as looks from './looks.js';
import { sounds } from './effects.js';

/** What a platform adds to a rider's speed, in m/s: 30 km/h. */
const PUSH = 30 / 3.6;
/** How far a platform can turn a rider toward where they look, in radians. */
const TURN = 0.7;
/** Meters around a platform's edge, below its top and above it, within which it still catches a rider. */
const EDGE = 0.4, BELOW = 0.5, ABOVE = 2.4;

/**
 * Three platforms in the sky behind every ramp. Each one makes a rider faster and throws them on, just far enough for the
 * next one, but only in the direction they look. The terrain knows where they are.
 */
export class Skyway extends Component {
  hero = null;
  eyes = null;
  effects = null;
  /** Without it nothing is drawn. */
  shown = true;
  reach = 320;
  /** Called with the number of the platform, 1 to 3, and the speed it gave in m/s. */
  onThrow = null;
  /** Meters to the closest platform, seen from above. */
  nearest = Infinity;

  _built = new Map();
  _at = { x: Infinity, z: 0 };
  /** The last platform touched, and seconds until it counts again. */
  _last = null;
  _rest = 0;

  onAttach() { this.onUpdate(); }

  onFixedUpdate(dt) {
    const { hero } = this, { terrain } = this.scene, { down } = terrain, p = hero.body.position, feet = p.y - hero.height / 2;
    this._rest -= dt;
    this.nearest = Infinity;
    if (hero.fallen) return;
    for (const pad of terrain.padsNear(p.x, p.z, 45)) {
      const dx = p.x - pad.x, dz = p.z - pad.z, above = feet - pad.y;
      this.nearest = Math.min(this.nearest, Math.hypot(dx, dz));
      if (above < -BELOW || above > ABOVE || (pad === this._last && this._rest > 0)) continue;
      if (Math.abs(dx * down.x + dz * down.z) > looks.PAD.length / 2 + EDGE || Math.abs(dz * down.x - dx * down.z) > looks.PAD.width / 2 + EDGE) continue;
      this._throw(pad, feet);
      return;
    }
  }

  _throw(pad, feet) {
    const { hero } = this, { next } = pad, p = hero.body.position, v = hero.body.velocity, gravity = -this.scene.physics.gravity.y;
    const before = hero.speedOverGround, speed = Math.max(before, Math.min(before + PUSH, hero.limit));
    const way = before > 1 ? Math.atan2(-v.x, -v.z) : hero.yaw, turn = hero.yaw - way;
    const yaw = way + clamp(turn - Math.round(turn / (Math.PI * 2)) * Math.PI * 2, -TURN, TURN);
    // As high as it takes to come down on the next one at this speed. The last one is a big jump.
    let up = 6;
    if (next) {
      const time = clamp(Math.hypot(next.x - p.x, next.z - p.z) / speed, 0.4, 2.2);
      up = clamp((next.y + 0.8 - feet) / time + (gravity * time) / 2, 2, 15);
    }
    v.set(-Math.sin(yaw) * speed, up, -Math.cos(yaw) * speed);
    this._last = pad;
    this._rest = 1;

    sounds.sky(this.engine?.audio, pad.n);
    this.eyes?.shake(0.15);
    this.effects?.light(p, 16, 7);
    this.effects?.sparks(p.clone().add({ x: 0, y: -0.9, z: 0 }), { x: 0, y: 1, z: 0 }, 16);
    this.onThrow?.(pad.n, speed - before);
  }

  onUpdate() {
    if (!this.shown) return;
    const { x, z } = this.hero.entity.position, { terrain } = this.scene;
    if (Math.hypot(x - this._at.x, z - this._at.z) < 20) return;
    this._at = { x, z };
    for (const [pad, entity] of this._built) {
      if (Math.hypot(pad.x - x, pad.z - z) <= this.reach + 25) continue;
      entity.destroy();
      this._built.delete(pad);
    }
    for (const pad of terrain.padsNear(x, z, this.reach)) {
      if (this._built.has(pad)) continue;
      this._built.set(pad, this.scene.create({
        parent: this.entity, position: [pad.x, pad.y, pad.z], rotation: [0, terrain.facing * RAD2DEG, 0],
        components: [new MeshRenderer({ geometry: looks.padShape, material: looks.padGlow, tint: looks.padColors[pad.n - 1] })],
      }));
    }
  }
}
