import { CONTACT_MARGIN } from './narrowphase.js';
import { SPHERE, BOX } from './shapes.js';

const SLOP = 0.004;
const PUSH_RATE = 0.2;
const MAX_PUSH_SPEED = 3;
const RESTITUTION_THRESHOLD = 0.6;
const MATCH_DISTANCE_SQ = 0.05 * 0.05;

/** A persistent touching pair. Impulses carry over between steps, which is what makes stacks stable. */
export class Contact {
  constructor(key, shapeA, shapeB) {
    this.key = key;
    this.shapeA = shapeA;
    this.shapeB = shapeB;
    this.bodyA = shapeA.body;
    this.bodyB = shapeB.body;
    this.isTrigger = shapeA.isTrigger || shapeB.isTrigger;
    this.points = [];
    this._spare = [];
    this.touching = false;
    this.wasTouching = false;
    /** Closing speed when the shapes met, before the solver ran. */
    this.approachSpeed = 0;
    this.stamp = 0;
  }

  other(body) { return this.bodyA === body ? this.bodyB : this.bodyA; }

  get impulse() {
    let sum = 0;
    for (const p of this.points) sum += p.jn;
    return sum;
  }

  /** Replaces the points, passing impulses on to those that match an old one. */
  setPoints(manifold) {
    const old = this.points, next = this._spare;
    const a = this.bodyA, b = this.bodyB;
    const single = manifold.count === 1 && old.length === 1;
    for (let i = 0; i < manifold.count; i++) {
      const src = manifold.points[i], p = this._pool(i);
      p.nx = src.nx; p.ny = src.ny; p.nz = src.nz; p.sep = src.sep;
      p.x = src.x; p.y = src.y; p.z = src.z;
      p.ax = src.x - a.position.x; p.ay = src.y - a.position.y; p.az = src.z - a.position.z;
      p.bx = src.x - b.position.x; p.by = src.y - b.position.y; p.bz = src.z - b.position.z;
      toLocal(a.rotation, p.ax, p.ay, p.az, p.la);
      toLocal(b.rotation, p.bx, p.by, p.bz, p.lb);
      p.jn = p.j1 = p.j2 = p.jp = 0;
      let match = single ? old[0] : null, best = MATCH_DISTANCE_SQ;
      if (!single) {
        for (const o of old) {
          // A sliding point stands still on one of the two bodies, so either one can match.
          const d = Math.min(distSq(o.la, p.la), distSq(o.lb, p.lb));
          if (d < best) { best = d; match = o; }
        }
      }
      if (match && match.nx * p.nx + match.ny * p.ny + match.nz * p.nz > 0.9) {
        p.jn = match.jn; p.j1 = match.j1; p.j2 = match.j2;
      }
      next.push(p);
    }
    this.points = next;
    this._spare = old;
    old.length = 0;
  }

  _pool(i) {
    // Two sets of point objects are swapped between steps so that nothing is allocated.
    this._sets ??= [[], []];
    if (i === 0) this._flip = !this._flip;
    const set = this._sets[this._flip ? 1 : 0];
    return (set[i] ??= { la: [0, 0, 0], lb: [0, 0, 0] });
  }

  minSeparation() {
    let s = Infinity;
    for (const p of this.points) if (p.sep < s) s = p.sep;
    return s;
  }

  updateTouching() {
    if (this.isTrigger) {
      this.touching = this.minSeparation() <= 0;
      return;
    }
    const limit = this.wasTouching ? CONTACT_MARGIN : SLOP;
    this.touching = this.points.length > 0 && (this.minSeparation() <= limit || this.impulse > 0);
  }

  prepare(dt) {
    const a = this.bodyA, b = this.bodyB, sa = this.shapeA, sb = this.shapeB;
    this.friction = Math.sqrt(sa.friction * sb.friction);
    this.restitution = Math.max(sa.restitution, sb.restitution);
    const va = a.velocity, wa = a.angularVelocity, vb = b.velocity, wb = b.angularVelocity;
    this.approachSpeed = 0;
    for (const p of this.points) {
      const { nx, ny, nz } = p;
      // Any two directions perpendicular to the normal will do, as long as the choice is repeatable.
      if (Math.abs(nx) > 0.6) { const l = 1 / Math.hypot(nx, ny); p.ux = -ny * l; p.uy = nx * l; p.uz = 0; }
      else { const l = 1 / Math.hypot(ny, nz); p.ux = 0; p.uy = -nz * l; p.uz = ny * l; }
      p.vx = ny * p.uz - nz * p.uy; p.vy = nz * p.ux - nx * p.uz; p.vz = nx * p.uy - ny * p.ux;
      p.mn = effectiveMass(a, b, p, nx, ny, nz);
      p.m1 = effectiveMass(a, b, p, p.ux, p.uy, p.uz);
      p.m2 = effectiveMass(a, b, p, p.vx, p.vy, p.vz);
      p.speculative = p.sep > 0 ? p.sep / dt : 0;
      p.push = Math.min(MAX_PUSH_SPEED, (PUSH_RATE * Math.max(0, -p.sep - SLOP)) / dt);
      const rx = vb.x + wb.y * p.bz - wb.z * p.by - va.x - wa.y * p.az + wa.z * p.ay;
      const ry = vb.y + wb.z * p.bx - wb.x * p.bz - va.y - wa.z * p.ax + wa.x * p.az;
      const rz = vb.z + wb.x * p.by - wb.y * p.bx - va.z - wa.x * p.ay + wa.y * p.ax;
      p.vn0 = rx * nx + ry * ny + rz * nz;
      p.peak = 0;
      this.approachSpeed = Math.max(this.approachSpeed, -p.vn0);
    }
  }

  warmStart() {
    for (const p of this.points) {
      applyImpulse(this.bodyA, this.bodyB, p,
        p.nx * p.jn + p.ux * p.j1 + p.vx * p.j2,
        p.ny * p.jn + p.uy * p.j1 + p.vy * p.j2,
        p.nz * p.jn + p.uz * p.j1 + p.vz * p.j2);
    }
  }

  solveVelocity() {
    const a = this.bodyA, b = this.bodyB, mu = this.friction;
    const va = a.velocity, wa = a.angularVelocity, vb = b.velocity, wb = b.angularVelocity;
    for (const p of this.points) {
      let rx = vb.x + wb.y * p.bz - wb.z * p.by - va.x - wa.y * p.az + wa.z * p.ay;
      let ry = vb.y + wb.z * p.bx - wb.x * p.bz - va.y - wa.z * p.ax + wa.x * p.az;
      let rz = vb.z + wb.x * p.by - wb.y * p.bx - va.z - wa.x * p.ay + wa.y * p.ax;

      // Friction, limited to a cone around the current normal impulse.
      let j1 = p.j1 - p.m1 * (rx * p.ux + ry * p.uy + rz * p.uz);
      let j2 = p.j2 - p.m2 * (rx * p.vx + ry * p.vy + rz * p.vz);
      const max = mu * p.jn, len = Math.sqrt(j1 * j1 + j2 * j2);
      if (len > max) { const k = len > 0 ? max / len : 0; j1 *= k; j2 *= k; }
      const d1 = j1 - p.j1, d2 = j2 - p.j2;
      p.j1 = j1; p.j2 = j2;
      applyImpulse(a, b, p, p.ux * d1 + p.vx * d2, p.uy * d1 + p.vy * d2, p.uz * d1 + p.vz * d2);

      rx = vb.x + wb.y * p.bz - wb.z * p.by - va.x - wa.y * p.az + wa.z * p.ay;
      ry = vb.y + wb.z * p.bx - wb.x * p.bz - va.y - wa.z * p.ax + wa.x * p.az;
      rz = vb.z + wb.x * p.by - wb.y * p.bx - va.z - wa.x * p.ay + wa.y * p.ax;
      const jn = Math.max(0, p.jn - p.mn * (rx * p.nx + ry * p.ny + rz * p.nz + p.speculative));
      const dn = jn - p.jn;
      p.jn = jn;
      if (jn > p.peak) p.peak = jn;
      applyImpulse(a, b, p, p.nx * dn, p.ny * dn, p.nz * dn);
    }
  }

  /** Runs after the main solve, so bounce doesn't fight with resting contact. */
  applyRestitution() {
    const e = this.restitution;
    if (e === 0) return;
    const a = this.bodyA, b = this.bodyB;
    const va = a.velocity, wa = a.angularVelocity, vb = b.velocity, wb = b.angularVelocity;
    for (const p of this.points) {
      if (p.vn0 > -RESTITUTION_THRESHOLD || p.peak === 0) continue;
      const rx = vb.x + wb.y * p.bz - wb.z * p.by - va.x - wa.y * p.az + wa.z * p.ay;
      const ry = vb.y + wb.z * p.bx - wb.x * p.bz - va.y - wa.z * p.ax + wa.x * p.az;
      const rz = vb.z + wb.x * p.by - wb.y * p.bx - va.z - wa.x * p.ay + wa.y * p.ax;
      const jn = Math.max(0, p.jn - p.mn * (rx * p.nx + ry * p.ny + rz * p.nz + e * p.vn0));
      const dn = jn - p.jn;
      p.jn = jn;
      applyImpulse(a, b, p, p.nx * dn, p.ny * dn, p.nz * dn);
    }
  }

  /** Separates overlapping bodies through the throwaway push velocities. */
  solvePush() {
    const a = this.bodyA, b = this.bodyB;
    const va = a.pushVelocity, wa = a.pushAngular, vb = b.pushVelocity, wb = b.pushAngular;
    for (const p of this.points) {
      if (p.push === 0) continue;
      const rx = vb.x + wb.y * p.bz - wb.z * p.by - va.x - wa.y * p.az + wa.z * p.ay;
      const ry = vb.y + wb.z * p.bx - wb.x * p.bz - va.y - wa.z * p.ax + wa.x * p.az;
      const rz = vb.z + wb.x * p.by - wb.y * p.bx - va.z - wa.x * p.ay + wa.y * p.ax;
      const jp = Math.max(0, p.jp - p.mn * (rx * p.nx + ry * p.ny + rz * p.nz - p.push));
      const d = jp - p.jp;
      p.jp = jp;
      const x = p.nx * d, y = p.ny * d, z = p.nz * d;
      va.x -= x * a.invMass; va.y -= y * a.invMass; va.z -= z * a.invMass;
      vb.x += x * b.invMass; vb.y += y * b.invMass; vb.z += z * b.invMass;
      addAngular(wa, a.invInertia, -(p.ay * z - p.az * y), -(p.az * x - p.ax * z), -(p.ax * y - p.ay * x));
      addAngular(wb, b.invInertia, p.by * z - p.bz * y, p.bz * x - p.bx * z, p.bx * y - p.by * x);
    }
  }
}

/**
 * Stops a ball from tripping on the seam between two boxes that form one flat floor.
 * A tilted contact whose point lies in the plane of a deeper one comes from an edge that is
 * flush with the surface already holding the ball up, so it is dropped.
 */
export function smoothSeams(body) {
  let count = 0, deepest = null, flip = 1;
  for (const c of body.contacts) {
    if (!isRoundOnBox(c, body) || !c.points.length) continue;
    count++;
    for (const p of c.points) {
      if (!deepest || p.sep < deepest.sep) { deepest = p; flip = c.bodyA === body ? -1 : 1; }
    }
  }
  if (count < 2) return;
  const nx = deepest.nx * flip, ny = deepest.ny * flip, nz = deepest.nz * flip;
  for (const c of body.contacts) {
    if (!isRoundOnBox(c, body)) continue;
    const s = c.bodyA === body ? -1 : 1;
    for (let i = c.points.length - 1; i >= 0; i--) {
      const p = c.points[i];
      const tilted = (p.nx * nx + p.ny * ny + p.nz * nz) * s < 0.999999;
      const height = (p.x - deepest.x) * nx + (p.y - deepest.y) * ny + (p.z - deepest.z) * nz;
      if (tilted && Math.abs(height) < 0.01) c.points.splice(i, 1);
    }
  }
}

function isRoundOnBox(c, body) {
  if (c.isTrigger) return false;
  const mine = c.bodyA === body ? c.shapeA : c.shapeB, other = c.bodyA === body ? c.shapeB : c.shapeA;
  return mine.type >= SPHERE && other.type === BOX && other.body.invMass === 0;
}

function toLocal(q, x, y, z, out) {
  const tx = 2 * (q.z * y - q.y * z), ty = 2 * (q.x * z - q.z * x), tz = 2 * (q.y * x - q.x * y);
  out[0] = x + q.w * tx - q.y * tz + q.z * ty;
  out[1] = y + q.w * ty - q.z * tx + q.x * tz;
  out[2] = z + q.w * tz - q.x * ty + q.y * tx;
}

const distSq = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

function addAngular(w, I, x, y, z) {
  w.x += I[0] * x + I[3] * y + I[6] * z;
  w.y += I[1] * x + I[4] * y + I[7] * z;
  w.z += I[2] * x + I[5] * y + I[8] * z;
}

function applyImpulse(a, b, p, x, y, z) {
  const va = a.velocity, vb = b.velocity;
  va.x -= x * a.invMass; va.y -= y * a.invMass; va.z -= z * a.invMass;
  vb.x += x * b.invMass; vb.y += y * b.invMass; vb.z += z * b.invMass;
  addAngular(a.angularVelocity, a.invInertia, -(p.ay * z - p.az * y), -(p.az * x - p.ax * z), -(p.ax * y - p.ay * x));
  addAngular(b.angularVelocity, b.invInertia, p.by * z - p.bz * y, p.bz * x - p.bx * z, p.bx * y - p.by * x);
}

function effectiveMass(a, b, p, nx, ny, nz) {
  const k = a.invMass + b.invMass +
    angularTerm(a.invInertia, p.ay * nz - p.az * ny, p.az * nx - p.ax * nz, p.ax * ny - p.ay * nx) +
    angularTerm(b.invInertia, p.by * nz - p.bz * ny, p.bz * nx - p.bx * nz, p.bx * ny - p.by * nx);
  return k > 0 ? 1 / k : 0;
}

const angularTerm = (I, x, y, z) =>
  x * (I[0] * x + I[3] * y + I[6] * z) + y * (I[1] * x + I[4] * y + I[7] * z) + z * (I[2] * x + I[5] * y + I[8] * z);
