import { Vec3 } from '../math/vec3.js';
import { Quat } from '../math/quat.js';
import { writeAxes } from './shapes.js';

const MAX_ANGULAR_SPEED = 100;
const axes = new Float64Array(9);
const tmp = new Float64Array(9);

/**
 * A rigid body. Its center of mass is always at its own origin.
 *
 * Types:
 * - `dynamic`: moved by forces and collisions
 * - `kinematic`: moved by your code, pushes dynamic bodies, never pushed back
 * - `static`: never moves
 */
export class Body {
  constructor({
    type = 'dynamic', shapes = [], position, rotation, mass, density = 1, linearDamping = 0.02, angularDamping = 0.05,
    gravityScale = 1, fixedRotation = false, canSleep = true, continuous = false, velocity, angularVelocity,
  } = {}) {
    this.type = type;
    this.shapes = [];
    this.position = Vec3.from(position);
    this.rotation = Quat.from(rotation);
    this.velocity = Vec3.from(velocity);
    this.angularVelocity = Vec3.from(angularVelocity);
    this.linearDamping = linearDamping;
    this.angularDamping = angularDamping;
    this.gravityScale = gravityScale;
    this.fixedRotation = fixedRotation;
    this.canSleep = canSleep;
    /** Sweep-tests fast motion so the body can't pass through thin walls. */
    this.continuous = continuous;
    this.enabled = true;
    this.sleeping = false;
    this.sleepTime = 0;
    /** Free slot for your own data; RigidBody stores itself here. */
    this.userData = null;

    this.world = null;
    this.contacts = new Set();
    this.previousPosition = this.position.clone();
    this.previousRotation = this.rotation.clone();

    this.force = new Vec3();
    this.torque = new Vec3();
    // Correction velocities: they fix overlap without adding energy to the real ones.
    this.pushVelocity = new Vec3();
    this.pushAngular = new Vec3();

    this.mass = 0;
    this.invMass = 0;
    this._massOption = mass;
    this._density = density;
    this._invInertiaLocal = new Float64Array(9);
    this.invInertia = new Float64Array(9);
    this._island = 0;

    for (const s of shapes) this.addShape(s);
    this.updateMass();
  }

  addShape(shape) {
    if (shape.body) throw new Error('This shape already belongs to a body');
    shape.body = this;
    this.shapes.push(shape);
    this.world?._addShape(shape);
    if (this.world) this.updateMass();
    return shape;
  }

  /** Recomputes mass and inertia. Call it after changing shape sizes or `type`. */
  updateMass() {
    this.mass = this.invMass = 0;
    this._invInertiaLocal.fill(0);
    if (this.type === 'dynamic') {
      const solid = this.shapes.filter((s) => !s.isTrigger);
      const volume = solid.reduce((sum, s) => sum + s.volume, 0);
      this.mass = this._massOption ?? (volume * this._density || 1);
      if (!(this.mass > 0)) throw new Error(`A dynamic body needs a positive mass, got ${this.mass}`);
      this.invMass = 1 / this.mass;
      if (!this.fixedRotation && solid.length) {
        const I = new Float64Array(9);
        for (const s of solid) addInertia(I, s, (this.mass * s.volume) / volume);
        invertSymmetric(this._invInertiaLocal, I);
      }
    }
    this.updateInertia();
  }

  updateInertia() {
    if (!this.invMass || this.fixedRotation) { this.invInertia.fill(0); return; }
    writeAxes(axes, this.rotation);
    rotateTensor(this.invInertia, axes, this._invInertiaLocal);
  }

  get isDynamic() { return this.type === 'dynamic'; }

  wake() {
    this.sleeping = false;
    this.sleepTime = 0;
  }

  /** Continuous push in newtons for this step, at `point` in world space or the center of mass. */
  applyForce(force, point) {
    if (!this.invMass) return;
    this.wake();
    this.force.add(force);
    if (point) this.torque.add(arm.subVectors(point, this.position).cross(force));
  }

  applyTorque(torque) {
    if (!this.invMass) return;
    this.wake();
    this.torque.add(torque);
  }

  /** Instant change in momentum. */
  applyImpulse(impulse, point) {
    if (!this.invMass) return;
    this.wake();
    this.velocity.addScaled(impulse, this.invMass);
    if (point) this.applyAngularImpulse(arm.subVectors(point, this.position).cross(impulse));
  }

  applyAngularImpulse(j) {
    const I = this.invInertia, w = this.angularVelocity;
    w.x += I[0] * j.x + I[3] * j.y + I[6] * j.z;
    w.y += I[1] * j.x + I[4] * j.y + I[7] * j.z;
    w.z += I[2] * j.x + I[5] * j.y + I[8] * j.z;
  }

  /** World-space velocity of the body's material at a world-space point. */
  velocityAt(point, out = new Vec3()) {
    const w = this.angularVelocity, v = this.velocity;
    const x = point.x - this.position.x, y = point.y - this.position.y, z = point.z - this.position.z;
    return out.set(v.x + w.y * z - w.z * y, v.y + w.z * x - w.x * z, v.z + w.x * y - w.y * x);
  }

  /** Moves the body at once, without sweeping or smoothing in between. */
  teleport(position, rotation = this.rotation) {
    this.position.copy(Vec3.from(position));
    this.rotation.copy(rotation);
    this.previousPosition.copy(this.position);
    this.previousRotation.copy(this.rotation);
    this.updateInertia();
    for (const c of this.contacts) c.other(this).wake();
    this.wake();
    this.world?._shapesMoved(this);
  }

  /**
   * Whether something solid is holding the body up.
   * `minNormalY` sets the steepest slope that counts: 1 is flat ground, 0 is a wall.
   */
  isGrounded(minNormalY = 0.6) { return this.groundContact(minNormalY) !== null; }

  /** The flattest supporting contact as `{ normal, body }`, or null. */
  groundContact(minNormalY = 0.6) {
    let best = null, bestY = minNormalY;
    for (const c of this.contacts) {
      if (!c.touching || c.isTrigger) continue;
      const sign = c.bodyA === this ? -1 : 1;
      for (const p of c.points) {
        if (p.ny * sign >= bestY) {
          bestY = p.ny * sign;
          best = { normal: new Vec3(p.nx * sign, p.ny * sign, p.nz * sign), body: c.other(this) };
        }
      }
    }
    return best;
  }

  _integrateVelocity(dt, gravity) {
    const v = this.velocity, w = this.angularVelocity, k = this.invMass * dt, g = this.gravityScale * dt;
    v.x += gravity.x * g + this.force.x * k;
    v.y += gravity.y * g + this.force.y * k;
    v.z += gravity.z * g + this.force.z * k;
    this.applyAngularImpulse(this.torque.scale(dt));
    v.scale(1 / (1 + dt * this.linearDamping));
    w.scale(1 / (1 + dt * this.angularDamping));
    w.clampLength(MAX_ANGULAR_SPEED);
  }

  /** `fraction` shortens the move without changing the velocity. */
  _integratePosition(dt, fraction = 1) {
    const v = this.velocity, w = this.angularVelocity, pv = this.pushVelocity, pw = this.pushAngular;
    this.position.x += (v.x * fraction + pv.x) * dt;
    this.position.y += (v.y * fraction + pv.y) * dt;
    this.position.z += (v.z * fraction + pv.z) * dt;
    this.rotation.integrate(w.x + pw.x, w.y + pw.y, w.z + pw.z, dt);
    pv.set(0, 0, 0);
    pw.set(0, 0, 0);
    this.updateInertia();
  }
}

const arm = new Vec3();

/** Adds a shape's inertia to `I`, shifted to the body origin (parallel axis theorem). */
function addInertia(I, shape, mass) {
  const d = shape.inertia(mass), o = shape.offset;
  writeAxes(axes, shape.rotation);
  rotateTensor(tmp, axes, [d[0], 0, 0, 0, d[1], 0, 0, 0, d[2]]);
  for (let i = 0; i < 9; i++) I[i] += tmp[i];
  I[0] += mass * (o.y * o.y + o.z * o.z);
  I[4] += mass * (o.x * o.x + o.z * o.z);
  I[8] += mass * (o.x * o.x + o.y * o.y);
  I[1] -= mass * o.x * o.y; I[3] -= mass * o.x * o.y;
  I[2] -= mass * o.x * o.z; I[6] -= mass * o.x * o.z;
  I[5] -= mass * o.y * o.z; I[7] -= mass * o.y * o.z;
}

const rt = new Float64Array(9);
/** out = R * T * transpose(R), all column-major. */
function rotateTensor(out, R, T) {
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) rt[c * 3 + r] = R[r] * T[c * 3] + R[3 + r] * T[c * 3 + 1] + R[6 + r] * T[c * 3 + 2];
  }
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 3; r++) out[c * 3 + r] = rt[r] * R[c] + rt[3 + r] * R[3 + c] + rt[6 + r] * R[6 + c];
  }
}

export function invertSymmetric(out, m) {
  const a = m[0], b = m[3], c = m[6], d = m[4], e = m[7], f = m[8];
  const A = d * f - e * e, B = c * e - b * f, C = b * e - c * d;
  const det = a * A + b * B + c * C, i = det ? 1 / det : 0;
  out[0] = A * i; out[4] = (a * f - c * c) * i; out[8] = (a * d - b * b) * i;
  out[1] = out[3] = B * i;
  out[2] = out[6] = C * i;
  out[5] = out[7] = (b * c - a * e) * i;
}
