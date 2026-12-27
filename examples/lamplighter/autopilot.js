import { Component, RigidBody, Vec3 } from '../../src/index.js';
import { Player } from './player.js';

/**
 * Each step rolls toward `to` (x, z) until within `near` meters, pushing with at most `speed`.
 * `when` waits for a condition first, `jump` jumps on arrival, `fly` then lets go until landing,
 * `ride` stays on a named entity `until` a condition holds, and `pause` waits some seconds.
 */
const ROUTE = [
  { to: [0, -4] }, { to: [0, -10] }, { to: [0, -15] }, { to: [0, -23], near: 1.2 },
  { to: [0, -25], near: 0.5, speed: 0.4 }, { to: [0, -29], near: 0.8, speed: 0.4 }, { to: [0, -37], near: 0.8, speed: 0.4 },
  { to: [1, -41], near: 0.6, speed: 0.4 }, { to: [2.2, -41], near: 0.5, speed: 0.25 },
  { to: [5.3, -41], near: 0.8, speed: 0.6, when: (s) => s.find('Ferry').position.x < 5.4 },
  { ride: 'Ferry', until: (s) => s.find('Ferry').position.x > 12.9 },
  { to: [19.3, -41] }, { to: [19.3, -44.4], near: 0.8, speed: 0.5 }, { to: [19.3, -58], near: 1, speed: 0.6 },
  { to: [19.3, -60.4], near: 0.6, speed: 0.4 },
  { to: [14.6, -61.2], near: 0.8, speed: 0.6 }, { to: [14.6, -65], near: 0.7, fly: true },
  { to: [2, -65], near: 1, speed: 0.4 }, { to: [2, -68.2], near: 0.5, speed: 0.6, jump: true },
  { to: [2, -72.4], near: 0.5, speed: 0.6 }, { to: [1.7, -73.3], near: 0.5, speed: 0.5, jump: true },
  { to: [1.2, -77], near: 0.5, speed: 0.6 }, { to: [1.5, -77.9], near: 0.5, speed: 0.5, jump: true },
  { to: [2.8, -81.6], near: 0.5, speed: 0.6 }, { to: [2.6, -82.5], near: 0.5, speed: 0.5, jump: true },
  { to: [2, -87] }, { to: [2, -92], near: 0.8 }, { pause: 3 }, { to: [2, -97], near: 0.3 },
];

/** Plays the course by itself. Used by the tests, and by opening the game with `?bot`. */
export class Autopilot extends Component {
  index = 0;
  /** Seconds spent on the current step. */
  elapsed = 0;

  onStart() {
    this.player = this.entity.get(Player);
    this.body = this.entity.get(RigidBody).body;
  }

  get step() { return ROUTE[this.index]; }
  get done() { return this.index >= ROUTE.length; }

  onFixedUpdate(dt) {
    if (this.done) return;
    const { step, scene, body, player } = this;
    this.elapsed += dt;
    if (step.pause) {
      player.move.set(0, 0, 0);
      if (this.elapsed >= step.pause) this._next();
    } else if (step.ride) {
      const { x, z } = scene.find(step.ride).position;
      this._steer(x, z, 0.5);
      if (step.until(scene)) this._next();
    } else if (this._flying) {
      player.move.set(0, 0, 0);
      if (this.elapsed - this._flying > 0.3 && player.grounded) this._next();
    } else if (step.when && !this._cleared) {
      this._wait ??= body.position.clone();
      this._steer(this._wait.x, this._wait.z, 0.3);
      this._cleared = step.when(scene);
    } else {
      this._steer(...step.to, step.speed);
      if (Math.hypot(body.position.x - step.to[0], body.position.z - step.to[1]) >= (step.near ?? 1)) return;
      if (step.jump) player.jump();
      if (step.fly) this._flying = this.elapsed;
      else this._next();
    }
  }

  _steer(x, z, speed = 1) {
    const p = this.body.position;
    this.player.move.copy(aim.set(x - p.x, 0, z - p.z)).scale(1.2).clampLength(speed);
  }

  _next() {
    this.index++;
    this.elapsed = 0;
    this._flying = this._cleared = this._wait = null;
  }
}

const aim = new Vec3();
