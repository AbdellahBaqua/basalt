import { Component, Quat, RigidBody, Shapes, Vec3, clamp, damp, smoothstep } from '../../src/index.js';
import * as looks from './looks.js';
import { LAYER } from './land.js';
import { dress, sounds } from './effects.js';

const TURN = Math.PI * 2;

/** `turns` are whole turns about the board's right, up and forward axes; `speed` is the reward in m/s. */
export const TRICKS = {
  kickflip: { name: 'Kickflip', time: 0.42, turns: [0, 0, 1], speed: 2.4 },
  heelflip: { name: 'Heelflip', time: 0.42, turns: [0, 0, -1], speed: 2.4 },
  shove: { name: '360 shove-it', time: 0.46, turns: [0, 1, 0], speed: 2.8 },
  treflip: { name: '360 flip', time: 0.6, turns: [0, 1, 1], speed: 4 },
};
const SPIN = { name: '360 spin', speed: 5 };
/** Nobody gets faster than this over the ground, in m/s: 250 km/h. */
export const TOP_SPEED = 250 / 3.6;
/** Landing with this much of a trick done still counts. */
const NEARLY = 0.78;

/**
 * The board under the player's feet, and what it can do in the air. A clean landing turns every trick into speed;
 * coming down in the middle of one costs half of it.
 */
export class Tricks extends Component {
  hero = null;
  eyes = null;
  effects = null;

  /** Called with the names so far each time a trick is finished in the air. */
  onTrick = null;
  /** Called with `{ names, gain }` after a clean landing. `gain` is in m/s. */
  onLanded = null;
  onBail = null;

  /** Whether the board comes up in front in the air, where a first-person view can see it. */
  close = true;
  /** Tricks can't push a glide past this, in m/s. Agents have learned with this one; people get TOP_SPEED. */
  top = 38;

  /** The trick being done: `{ key, t }`. */
  trick = null;
  landed = 0;
  best = 0;

  _air = null;
  _queued = null;
  _boost = 0;
  _lift = 0;
  _size = 0;
  _lost = 0;
  _up = new Vec3(0, 1, 0);

  onAttach() {
    if (!this.eyes) return; // Nobody is looking.
    this.board = dress(this.scene.create({ name: 'Board' }), looks.board);
    this.board.active = false;
  }

  onDetach() { this.board?.destroy(); }

  /** Asks for a trick. On the ground the board is popped into the air first. */
  do(key) {
    const { hero } = this;
    if (!hero.gliding || hero.fallen || this._lost > 0) return false;
    if (hero.grounded) {
      if (hero.jumpWait > hero.jumpBuffer) return false;
      hero.jump();
    }
    this._queued = { key, t: 0 };
    return true;
  }

  /** Knocks the rider down, just as a failed trick does. */
  drop() {
    this.trick = this._air = null;
    this._boost = 0;
    this._bail();
  }

  onFixedUpdate(dt) {
    const { hero } = this;
    this._lost = Math.max(0, this._lost - dt);
    if (this._queued && (this._queued.t += dt) > 0.4) this._queued = null;
    if (!hero.gliding) {
      this.trick = this._air = this._queued = null;
      this._boost = 0;
      return;
    }
    // Whoever jumps off again at once has landed all the same.
    if (hero.touched && this._air) this._land();
    if (this._boost > 0) {
      // Spread over a few frames: a shove, not a jump cut. In the air it doesn't push upward.
      const v = hero.body.velocity, speed = hero.grounded ? v.length() : hero.speedOverGround, push = Math.min(this._boost, 24 * dt);
      this._boost -= push;
      if (speed > 0.5) {
        const k = Math.min(speed + push, Math.max(speed, hero.limit)) / speed;
        v.set(v.x * k, hero.grounded ? v.y * k : v.y, v.z * k);
      }
    }
    if (hero.grounded) return;
    const air = (this._air ??= { t: 0, spun: 0, yaw: hero.yaw, done: [] });
    air.t += dt;
    air.spun += hero.yaw - air.yaw;
    air.yaw = hero.yaw;
    if (this.trick && (this.trick.t += dt) >= TRICKS[this.trick.key].time) this._finish();
    if (this._queued && !this.trick) {
      this.trick = { key: this._queued.key, t: 0 };
      this._queued = null;
      sounds.flip(this.engine?.audio);
    }
  }

  _finish() {
    this._air.done.push(TRICKS[this.trick.key]);
    this.trick = null;
    sounds.catch(this.engine?.audio);
    this.onTrick?.(this._air.done.map((t) => t.name));
  }

  _land() {
    if (this.trick && this.trick.t / TRICKS[this.trick.key].time >= NEARLY) this._finish();
    const { done, spun } = this._air, bailed = this.trick !== null;
    this._air = this.trick = null;
    if (bailed) { this._bail(); return; }
    // The last 70 degrees of a full turn are forgiven, so long as the player faces the way they are going.
    for (let i = Math.floor((Math.abs(spun) + 1.2) / TURN); i > 0; i--) done.push(SPIN);
    if (!done.length) return;

    const seen = new Set();
    let gain = 0;
    for (const t of done) {
      gain += seen.has(t) ? t.speed / 2 : t.speed;
      seen.add(t);
    }
    // Different tricks in one jump are worth more together.
    gain = clamp(gain * (1 + 0.25 * (seen.size - 1)), 0, Math.max(0, this.top - this.hero.speedOverGround));
    this._boost += gain;
    this.landed += done.length;
    this.best = Math.max(this.best, done.length);
    sounds.landed(this.engine?.audio, done.length);
    this.effects?.clippings(this.hero.entity.position.clone().add({ x: 0, y: -0.8, z: 0 }), 16 + done.length * 8, new Vec3(0, 1, 0));
    this.onLanded?.({ names: done.map((t) => t.name), gain });
  }

  /** The board shoots off across the grass, and a new one turns up a moment later. */
  _bail() {
    const { hero, board, scene } = this, v = hero.body.velocity;
    const loose = board?.active && scene.create({
      position: board.position, rotation: board.rotation,
      components: [new RigidBody({
        shape: Shapes.box([0.22, 0.05, 0.8], { layer: LAYER.DEBRIS, mask: LAYER.WORLD, friction: 0.35 }), mass: 3,
        velocity: v.clone().scale(0.9).add({ x: 0, y: 2.5, z: 0 }), angularVelocity: [4, 7, 9], angularDamping: 0.8,
      })],
    });
    if (loose) {
      dress(loose, looks.board);
      scene.after(5, () => loose.destroy());
    }
    this._lost = 0.9;
    this._queued = null;
    // All of it, the fall included: on a slope the fall would turn straight back into speed.
    v.scale(0.45);
    this.eyes?.shake(0.35);
    this.eyes?.dip(9);
    sounds.bail(this.engine?.audio);
    this.onBail?.();
  }

  onLateUpdate(dt) {
    if (!this.board) return;
    const { hero, board, eyes } = this, showing = hero.gliding && this._lost <= 0, flying = this._air !== null && this._air.t > 0.05;
    this._size = damp(this._size, showing ? 1 : 0, 16, dt);
    board.active = showing || (this._lost <= 0 && this._size > 0.05);
    if (!board.active) { this._size = 0; return; }

    // Underfoot it follows the slope. In the air it comes up in front.
    this._lift = damp(this._lift, flying ? (this.trick ? 1 : 0.72) : 0, flying ? 11 : 16, dt);
    const p = hero.entity.position;
    this.scene.terrain.normalAt(p.x, p.z, up);
    if (flying) up.set(0, 1, 0);
    this._up.lerp(up, 1 - Math.exp(-10 * dt)).normalize();
    forward.set(-Math.sin(eyes.yaw), 0, -Math.cos(eyes.yaw));
    back.copy(forward).addScaled(this._up, -forward.dot(this._up)).normalize().negate();
    right.crossVectors(this._up, back);
    board.rotation.setFromBasis(right, this._up, back);

    const e = this.close ? this._lift * this._lift * (3 - 2 * this._lift) : 0, eye = eyes.entity.position;
    board.position.set(p.x, p.y - 0.86, p.z).addScaled(forward, 0.1);
    seen.copy(eye).addScaled(forward, 1.25);
    seen.y -= 0.62;
    board.position.lerp(seen, e);
    board.scale.set(1, 1, 1).scale(this._size);

    if (!this.trick) return;
    const { time, turns } = TRICKS[this.trick.key], t = smoothstep(0, 1, clamp(this.trick.t / time, 0, 1)) * TURN;
    board.rotation.multiply(flip.setEuler(turns[0] * t, turns[1] * t, turns[2] * t));
    board.position.y += Math.sin(t / 2) * 0.1;
  }
}

const [up, forward, back, right, seen] = Array.from({ length: 5 }, () => new Vec3());
const flip = new Quat();
