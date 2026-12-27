import { Vec3 } from '../math/vec3.js';
import { Body, invertSymmetric } from './body.js';

const CORRECTION_RATE = 0.2;

/**
 * Base for constraints between two bodies. Pass `bodyB: null` to attach to the world.
 * Connected bodies don't collide with each other unless `collideConnected` is set.
 *
 * Each joint is solved twice per step. `solve` works on the real velocities. `solvePush` closes
 * leftover gaps using the throwaway push velocities; doing that with the real ones would add a
 * little energy every step, which is enough to make a taut chain thrash.
 */
class Joint {
  constructor({ bodyA, bodyB = null, collideConnected = false }) {
    if (!bodyA) throw new Error('A joint needs bodyA');
    this.bodyA = bodyA;
    this.bodyB = bodyB ?? new Body({ type: 'static' });
    this.collideConnected = collideConnected;
    this.rA = new Vec3();
    this.rB = new Vec3();
  }

  _setAnchors(anchorA, anchorB) {
    this.localA = toLocalPoint(this.bodyA, Vec3.from(anchorA));
    this.localB = toLocalPoint(this.bodyB, Vec3.from(anchorB));
  }

  _updateArms() {
    this.rA.copy(this.localA).applyQuat(this.bodyA.rotation);
    this.rB.copy(this.localB).applyQuat(this.bodyB.rotation);
  }

  /** Vector from the anchor on A to the anchor on B. */
  _gap(out) {
    return out.copy(this.bodyB.position).add(this.rB).sub(this.bodyA.position).sub(this.rA);
  }

  /** Velocity of B's anchor relative to A's. */
  _anchorVelocity(out, push = false) {
    const a = this.bodyA, b = this.bodyB;
    out.crossVectors(spinOf(b, push), this.rB).add(push ? b.pushVelocity : b.velocity);
    return out.sub(t2.crossVectors(spinOf(a, push), this.rA)).sub(push ? a.pushVelocity : a.velocity);
  }

  _apply(j, push = false) {
    applyAt(this.bodyA, this.rA, j, -1, push);
    applyAt(this.bodyB, this.rB, j, 1, push);
  }
}

const t1 = new Vec3();
const t2 = new Vec3();
const t3 = new Vec3();
const K = new Float64Array(9);

const toLocalPoint = (body, p) => p.sub(body.position).applyQuat(body.rotation.clone().invert());
const spinOf = (body, push) => (push ? body.pushAngular : body.angularVelocity);

function applyAt(body, r, j, sign, push) {
  if (!body.invMass) return;
  (push ? body.pushVelocity : body.velocity).addScaled(j, body.invMass * sign);
  addSpin(body, t3.crossVectors(r, j), sign, push);
}

function addSpin(body, j, sign, push) {
  const I = body.invInertia, w = spinOf(body, push);
  w.x += (I[0] * j.x + I[3] * j.y + I[6] * j.z) * sign;
  w.y += (I[1] * j.x + I[4] * j.y + I[7] * j.z) * sign;
  w.z += (I[2] * j.x + I[5] * j.y + I[8] * j.z) * sign;
}

/** Pins a point on one body to a point on the other: ball and socket. */
export class PointJoint extends Joint {
  /** `anchor` is in world space, using the bodies' current poses. */
  constructor({ anchor, ...rest }) {
    super(rest);
    this._setAnchors(anchor, anchor);
    this.impulse = new Vec3();
    this._mass = new Float64Array(9);
    this._correction = new Vec3();
  }

  prepare(dt) {
    this._updateArms();
    K.fill(0);
    addPointMass(K, this.bodyA, this.rA);
    addPointMass(K, this.bodyB, this.rB);
    invertSymmetric(this._mass, K);
    this._gap(this._correction).scale(CORRECTION_RATE / dt);
    this._apply(this.impulse);
  }

  solve() {
    const j = this._respond(this._anchorVelocity(t1));
    this.impulse.add(j);
    this._apply(j);
  }

  solvePush() {
    this._apply(this._respond(this._anchorVelocity(t1, true).add(this._correction)), true);
  }

  /** Turns an unwanted relative velocity into the impulse that cancels it. */
  _respond(v) {
    const m = this._mass, { x, y, z } = v;
    return v.set(-(m[0] * x + m[3] * y + m[6] * z), -(m[1] * x + m[4] * y + m[7] * z), -(m[2] * x + m[5] * y + m[8] * z));
  }
}

/** Adds how the point at `r` responds to an impulse applied there, as a 3x3 matrix. */
function addPointMass(k, body, r) {
  if (!body.invMass) return;
  const m = body.invMass, I = body.invInertia, { x, y, z } = r;
  k[0] += m; k[4] += m; k[8] += m;
  const c = [[0, z, -y], [-z, 0, x], [y, -x, 0]]; // r crossed with each world axis
  for (let i = 0; i < 3; i++) {
    const [a, b, d] = c[i];
    const wx = I[0] * a + I[3] * b + I[6] * d, wy = I[1] * a + I[4] * b + I[7] * d, wz = I[2] * a + I[5] * b + I[8] * d;
    for (let j = 0; j < 3; j++) k[j * 3 + i] += c[j][0] * wx + c[j][1] * wy + c[j][2] * wz;
  }
}

/** Lets B turn around one axis relative to A, optionally driven by a motor. */
export class HingeJoint extends PointJoint {
  /**
   * `axis` is in world space. Set `motorSpeed` (rad/s) and `maxTorque` (N m) to drive it;
   * both can be changed at any time.
   */
  constructor({ axis = [0, 1, 0], motorSpeed = 0, maxTorque = 0, ...rest }) {
    super(rest);
    const n = Vec3.from(axis).normalize();
    this.localAxisA = n.clone().applyQuat(this.bodyA.rotation.clone().invert());
    this.localAxisB = n.clone().applyQuat(this.bodyB.rotation.clone().invert());
    this.motorSpeed = motorSpeed;
    this.maxTorque = maxTorque;
    this._rows = [row(), row()];
    this._motor = row();
  }

  prepare(dt) {
    super.prepare(dt);
    const a = this._motor.axis.copy(this.localAxisA).applyQuat(this.bodyA.rotation);
    const b = t2.copy(this.localAxisB).applyQuat(this.bodyB.rotation);
    // Two directions perpendicular to A's axis; B's axis must have no component along either.
    const u = Math.abs(a.x) > 0.6 ? new Vec3(-a.y, a.x, 0).normalize() : new Vec3(0, -a.z, a.y).normalize();
    const v = new Vec3().crossVectors(a, u);
    [u, v].forEach((dir, i) => {
      const r = this._rows[i];
      r.correction = (b.dot(dir) * CORRECTION_RATE) / dt;
      r.axis.crossVectors(b, dir);
      this._prepareRow(r);
    });
    this._prepareRow(this._motor);
    this._maxMotorImpulse = this.maxTorque * dt;
  }

  solve() {
    if (this._maxMotorImpulse > 0) {
      const r = this._motor, next = r.impulse - r.mass * (this._relativeSpin(r.axis) - this.motorSpeed);
      const clamped = Math.max(-this._maxMotorImpulse, Math.min(this._maxMotorImpulse, next));
      this._applyRow(r, clamped - r.impulse);
      r.impulse = clamped;
    } else {
      this._motor.impulse = 0;
    }
    for (const r of this._rows) {
      const j = -r.mass * this._relativeSpin(r.axis);
      r.impulse += j;
      this._applyRow(r, j);
    }
    super.solve();
  }

  solvePush() {
    for (const r of this._rows) this._applyRow(r, -r.mass * (this._relativeSpin(r.axis, true) + r.correction), true);
    super.solvePush();
  }

  _relativeSpin(axis, push) { return spinOf(this.bodyB, push).dot(axis) - spinOf(this.bodyA, push).dot(axis); }

  _prepareRow(r) {
    const k = spinResponse(this.bodyA, r.axis) + spinResponse(this.bodyB, r.axis);
    r.mass = k > 1e-12 ? 1 / k : 0;
    this._applyRow(r, r.impulse);
  }

  _applyRow(r, j, push) {
    addSpin(this.bodyA, r.axis, -j, push);
    addSpin(this.bodyB, r.axis, j, push);
  }
}

const row = () => ({ axis: new Vec3(), mass: 0, correction: 0, impulse: 0 });

function spinResponse(body, n) {
  const I = body.invInertia;
  return n.x * (I[0] * n.x + I[3] * n.y + I[6] * n.z) + n.y * (I[1] * n.x + I[4] * n.y + I[7] * n.z) + n.z * (I[2] * n.x + I[5] * n.y + I[8] * n.z);
}

/** Controls the distance between two points: a rod, a rope, or a spring. */
export class DistanceJoint extends Joint {
  /**
   * Anchors are in world space. `length` defaults to their current distance.
   * - `rope: true` only limits the maximum distance
   * - `stiffness` (N/m) and `damping` (N s/m) turn it into a spring
   */
  constructor({ anchorA, anchorB, length, rope = false, stiffness = 0, damping = 0, ...rest }) {
    super(rest);
    const a = Vec3.from(anchorA ?? this.bodyA.position), b = Vec3.from(anchorB ?? this.bodyB.position);
    this.length = length ?? a.distanceTo(b);
    this._setAnchors(a, b);
    this.rope = rope;
    this.stiffness = stiffness;
    this.damping = damping;
    this.impulse = 0;
    this._axis = new Vec3();
    this._j = new Vec3();
  }

  prepare(dt) {
    this._updateArms();
    const n = this._gap(this._axis), len = n.length(), error = len - this.length;
    if (len > 1e-9) n.scale(1 / len); else n.set(0, 1, 0);
    const k = this.bodyA.invMass + this.bodyB.invMass +
      spinResponse(this.bodyA, t1.crossVectors(this.rA, n)) + spinResponse(this.bodyB, t1.crossVectors(this.rB, n));
    this._softness = this._bias = this._correction = this._pushed = 0;
    if (this.stiffness > 0) {
      this._softness = 1 / (dt * (this.damping + dt * this.stiffness));
      this._bias = error * dt * this.stiffness * this._softness;
    } else if (this.rope && error < 0) {
      this._bias = error / dt; // Slack: it may still close the remaining distance this step.
    } else {
      this._correction = (error * CORRECTION_RATE) / dt;
    }
    this._mass = k + this._softness > 0 ? 1 / (k + this._softness) : 0;
    this._apply(this._j.copy(n).scale(this.impulse));
  }

  solve() {
    const speed = this._anchorVelocity(t1).dot(this._axis);
    let next = this.impulse - this._mass * (speed + this._bias + this._softness * this.impulse);
    if (this.rope) next = Math.min(0, next);
    const d = next - this.impulse;
    this.impulse = next;
    this._apply(this._j.copy(this._axis).scale(d));
  }

  solvePush() {
    if (this._correction === 0) return;
    let next = this._pushed - this._mass * (this._anchorVelocity(t1, true).dot(this._axis) + this._correction);
    if (this.rope) next = Math.min(0, next);
    const d = next - this._pushed;
    this._pushed = next;
    this._apply(this._j.copy(this._axis).scale(d), true);
  }
}
