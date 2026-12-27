import { Vec3 } from '../math/vec3.js';
import { Contact, smoothSeams } from './contact.js';
import { collide, Manifold, CONTACT_MARGIN } from './narrowphase.js';
import { raycastShape, sphereTouchesShape } from './queries.js';

const SLEEP_LINEAR_SQ = 0.06 ** 2;
const SLEEP_ANGULAR_SQ = 0.08 ** 2;
const SLEEP_DELAY = 0.5;
const KEY_STRIDE = 2 ** 26;

/**
 * Rigid body simulation: sweep and prune to find pairs, contact manifolds, and an iterative
 * impulse solver with warm starting. It knows nothing about entities or rendering.
 */
export class PhysicsWorld {
  constructor({ gravity = [0, -9.81, 0], velocityIterations = 10, pushIterations = 4 } = {}) {
    this.gravity = Vec3.from(gravity);
    this.velocityIterations = velocityIterations;
    this.pushIterations = pushIterations;
    /** @type {import('./body.js').Body[]} */
    this.bodies = [];
    this.joints = [];
    /** @type {Map<number, Contact>} */
    this.contacts = new Map();
    /** Contacts that disappeared while touching, up to and including the last step. */
    this.endedContacts = [];
    this._endedBetweenSteps = [];

    this._shapes = [];
    this._manifold = new Manifold();
    this._stamp = 0;
    this._unlinked = new Set();
  }

  addBody(body) {
    if (body.world) throw new Error('This body is already in a world');
    body.world = this;
    this.bodies.push(body);
    for (const s of body.shapes) this._addShape(s);
    return body;
  }

  removeBody(body) {
    if (body.world !== this) return;
    for (const c of [...body.contacts]) {
      c.other(body).wake();
      this._dropContact(c, this._endedBetweenSteps);
    }
    for (const j of this.joints.filter((j) => j.bodyA === body || j.bodyB === body)) this.removeJoint(j);
    this.bodies.splice(this.bodies.indexOf(body), 1);
    this._shapes = this._shapes.filter((s) => s.body !== body);
    body.world = null;
  }

  addJoint(joint) {
    this.joints.push(joint);
    if (!joint.collideConnected) this._unlinked.add(pairKey(bodyId(joint.bodyA), bodyId(joint.bodyB)));
    joint.bodyA.wake();
    joint.bodyB.wake();
    return joint;
  }

  removeJoint(joint) {
    const i = this.joints.indexOf(joint);
    if (i < 0) return;
    this.joints.splice(i, 1);
    this._unlinked.clear();
    for (const j of this.joints) if (!j.collideConnected) this._unlinked.add(pairKey(bodyId(j.bodyA), bodyId(j.bodyB)));
    joint.bodyA.wake();
    joint.bodyB.wake();
  }

  step(dt) {
    this.endedContacts = this._endedBetweenSteps;
    this._endedBetweenSteps = [];
    for (const c of this.contacts.values()) c.wasTouching = c.touching;

    for (const b of this.bodies) {
      b.previousPosition.copy(b.position);
      b.previousRotation.copy(b.rotation);
      if (!b.enabled) continue;
      if (b.type === 'kinematic') this._aimKinematic(b, dt);
      else if (b.isDynamic && !b.sleeping) b._integrateVelocity(dt, this.gravity);
    }

    this._findContacts();
    this._updateIslands();
    this._solve(dt);

    for (const b of this.bodies) {
      b.force.set(0, 0, 0);
      b.torque.set(0, 0, 0);
      if (!b.enabled || b.type === 'static' || b.sleeping) continue;
      if (b.continuous && b.isDynamic) this._limitMotion(b, dt);
      else b._integratePosition(dt);
      if (b._target) {
        b.position.copy(b._target.position);
        b.rotation.copy(b._target.rotation);
        b._target = null;
      }
      if (b.isDynamic) {
        const still = b.velocity.lengthSq() < SLEEP_LINEAR_SQ && b.angularVelocity.lengthSq() < SLEEP_ANGULAR_SQ;
        b.sleepTime = still ? b.sleepTime + dt : 0;
      }
    }
    for (const c of this.contacts.values()) c.updateTouching();
  }

  /**
   * Finds the nearest shape along a ray, or null.
   * @param {Vec3} origin
   * @param {Vec3} direction Does not need to be normalized.
   * @param {{mask?: number, ignore?: import('./body.js').Body, triggers?: boolean}} [options]
   * @returns {{body, shape, point: Vec3, normal: Vec3, distance: number} | null}
   */
  raycast(origin, direction, maxDistance = Infinity, { mask = 0xffffffff, ignore = null, triggers = false } = {}) {
    const l = direction.length();
    if (l < 1e-12) return null;
    const dx = direction.x / l, dy = direction.y / l, dz = direction.z / l;
    let best = null, limit = maxDistance;
    for (const s of this._shapes) {
      if (s.body === ignore || !s.body.enabled || !(s.layer & mask) || (s.isTrigger && !triggers)) continue;
      const hit = raycastShape(s, origin.x, origin.y, origin.z, dx, dy, dz, limit);
      if (hit) { best = { shape: s, ...hit }; limit = hit.distance; }
    }
    if (!best) return null;
    return {
      body: best.shape.body,
      shape: best.shape,
      distance: best.distance,
      point: new Vec3(origin.x + dx * best.distance, origin.y + dy * best.distance, origin.z + dz * best.distance),
      normal: new Vec3(best.nx, best.ny, best.nz),
    };
  }

  /** Bodies whose shapes touch a sphere. */
  overlapSphere(center, radius, { mask = 0xffffffff, triggers = false } = {}) {
    const found = new Set();
    for (const s of this._shapes) {
      if (!s.body.enabled || !(s.layer & mask) || (s.isTrigger && !triggers)) continue;
      if (sphereTouchesShape(s, center, radius)) found.add(s.body);
    }
    return [...found];
  }

  /** Throws dynamic bodies outward. The impulse fades to nothing at `radius`. */
  explode(center, radius, impulse) {
    const dir = new Vec3();
    for (const b of this.overlapSphere(center, radius)) {
      if (!b.isDynamic) continue;
      const d = dir.subVectors(b.position, center).length();
      dir.y += radius * 0.15;
      b.applyImpulse(dir.normalize().scale(impulse * Math.max(0, 1 - d / radius)));
    }
  }

  // ---- internals ----

  _addShape(shape) {
    shape.update(CONTACT_MARGIN);
    this._shapes.push(shape);
  }

  _shapesMoved(body) { for (const s of body.shapes) s.update(CONTACT_MARGIN); }

  /** Turns a requested pose into velocity, so whatever stands on the body gets carried along. */
  _aimKinematic(b, dt) {
    if (b._target) {
      const { position, rotation } = b._target;
      b.velocity.subVectors(position, b.position).scale(1 / dt);
      const q = rotation.clone().multiply(b.rotation.clone().invert());
      if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);
      const s = Math.hypot(q.x, q.y, q.z), k = s > 1e-9 ? (2 * Math.atan2(s, q.w)) / (s * dt) : 0;
      b.angularVelocity.set(q.x * k, q.y * k, q.z * k);
      b._driven = true;
    } else if (b._driven) {
      b.velocity.set(0, 0, 0);
      b.angularVelocity.set(0, 0, 0);
      b._driven = false;
    }
  }

  _findContacts() {
    const list = this._shapes, stamp = ++this._stamp;
    for (const s of list) if (s.body.type !== 'static' && !s.body.sleeping) s.update(CONTACT_MARGIN);
    // The order barely changes between steps, which is the best case for insertion sort.
    for (let i = 1; i < list.length; i++) {
      const s = list[i], x = s.min.x;
      let j = i - 1;
      while (j >= 0 && list[j].min.x > x) { list[j + 1] = list[j]; j--; }
      list[j + 1] = s;
    }

    for (let i = 0; i < list.length; i++) {
      const a = list[i], right = a.max.x;
      if (!a.body.enabled) continue;
      for (let j = i + 1; j < list.length && list[j].min.x <= right; j++) {
        const b = list[j];
        if (a.min.y > b.max.y || a.max.y < b.min.y || a.min.z > b.max.z || a.max.z < b.min.z) continue;
        this._updatePair(a, b, stamp);
      }
    }
    for (const c of this.contacts.values()) if (c.stamp !== stamp) this._dropContact(c);
    for (const b of this.bodies) if (b.isDynamic && !b.sleeping && b.contacts.size > 1) smoothSeams(b);
  }

  _updatePair(a, b, stamp) {
    const ba = a.body, bb = b.body;
    if (ba === bb || !bb.enabled) return;
    if (!(a.layer & b.mask) || !(b.layer & a.mask)) return;
    const trigger = a.isTrigger || b.isTrigger;
    if (trigger ? ba.type === 'static' && bb.type === 'static' : !ba.isDynamic && !bb.isDynamic) return;
    if (this._unlinked.size && this._unlinked.has(pairKey(bodyId(ba), bodyId(bb)))) return;

    if (a.type > b.type || (a.type === b.type && a.id > b.id)) [a, b] = [b, a];
    const key = a.id * KEY_STRIDE + b.id;
    let contact = this.contacts.get(key);
    if (!isActive(ba) && !isActive(bb)) {
      if (contact) contact.stamp = stamp; // Nothing moved, so the old contact still holds.
      return;
    }
    if (!collide(a, b, this._manifold)) return;
    if (!contact) {
      contact = new Contact(key, a, b);
      this.contacts.set(key, contact);
      ba.contacts.add(contact);
      bb.contacts.add(contact);
    }
    contact.stamp = stamp;
    contact.setPoints(this._manifold);
  }

  _dropContact(c, ended = this.endedContacts) {
    this.contacts.delete(c.key);
    c.bodyA.contacts.delete(c);
    c.bodyB.contacts.delete(c);
    if (c.touching) {
      c.touching = false;
      ended.push(c);
      // Losing a support should let whatever rested on it fall.
      if (!c.isTrigger) {
        if (c.bodyA.sleeping) c.bodyA.wake();
        if (c.bodyB.sleeping) c.bodyB.wake();
      }
    }
  }

  /** Groups touching bodies so that each pile falls asleep, and wakes up, as one. */
  _updateIslands() {
    const bodies = this.bodies;
    for (let i = 0; i < bodies.length; i++) { bodies[i]._index = i; bodies[i]._island = i; }
    const find = (i) => {
      while (bodies[i]._island !== i) i = bodies[i]._island = bodies[bodies[i]._island]._island;
      return i;
    };
    const link = (a, b) => {
      if (a.isDynamic && b.isDynamic) bodies[find(a._index)]._island = find(b._index);
      else if (isMovingKinematic(a)) b.wake();
      else if (isMovingKinematic(b)) a.wake();
    };
    for (const c of this.contacts.values()) if (!c.isTrigger) link(c.bodyA, c.bodyB);
    for (const j of this.joints) if (j.bodyA.world && j.bodyB.world) link(j.bodyA, j.bodyB);

    const restless = new Set();
    for (const b of bodies) {
      if (b.isDynamic && !b.sleeping && (!b.canSleep || b.sleepTime < SLEEP_DELAY)) restless.add(find(b._index));
    }
    for (const b of bodies) {
      if (!b.isDynamic) continue;
      if (restless.has(find(b._index))) {
        if (b.sleeping) b.wake();
      } else if (!b.sleeping) {
        b.sleeping = true;
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
      }
    }
  }

  _solve(dt) {
    const active = [];
    for (const c of this.contacts.values()) {
      if (!c.isTrigger && c.points.length && (isAwakeDynamic(c.bodyA) || isAwakeDynamic(c.bodyB))) active.push(c);
    }
    const joints = this.joints.filter((j) => isAwakeDynamic(j.bodyA) || isAwakeDynamic(j.bodyB));

    for (const c of active) c.prepare(dt);
    for (const j of joints) j.prepare(dt);
    for (const c of active) c.warmStart();
    for (let i = 0; i < this.velocityIterations; i++) {
      for (const j of joints) j.solve();
      for (const c of active) c.solveVelocity();
    }
    for (const c of active) c.applyRestitution();
    for (let i = 0; i < this.pushIterations; i++) {
      for (const j of joints) j.solvePush();
      for (const c of active) c.solvePush();
    }
  }

  /** Continuous collision: stops a fast body at the first surface in its path. */
  _limitMotion(b, dt) {
    const speed = b.velocity.length(), travel = speed * dt;
    const inner = b.shapes.length ? Math.min(...b.shapes.map((s) => s.innerRadius)) : 0;
    if (travel > inner * 0.5 && inner > 0) {
      const mask = b.shapes[0].mask;
      const hit = this.raycast(b.position, b.velocity, travel + inner, { ignore: b, mask });
      if (hit) {
        // Move just far enough to touch and keep the velocity; the next step resolves the impact.
        const allowed = Math.max(0, hit.distance - inner * 0.95);
        b._integratePosition(dt, Math.min(1, allowed / travel));
        return;
      }
    }
    b._integratePosition(dt);
  }
}

const isActive = (b) => (b.isDynamic ? !b.sleeping : isMovingKinematic(b));
const isAwakeDynamic = (b) => b.isDynamic && !b.sleeping;
const isMovingKinematic = (b) => b.type === 'kinematic' && (b.velocity.lengthSq() > 1e-10 || b.angularVelocity.lengthSq() > 1e-10);

let nextBodyId = 1;
const bodyId = (b) => (b._id ??= nextBodyId++);
const pairKey = (a, b) => (a < b ? a * KEY_STRIDE + b : b * KEY_STRIDE + a);
