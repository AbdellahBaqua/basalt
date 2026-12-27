import { Vec3 } from '../math/vec3.js';
import { Quat } from '../math/quat.js';

// The order matters: the narrow phase sorts each pair by type to halve the number of cases.
export const BOX = 0;
export const SPHERE = 1;
export const CAPSULE = 2;
export const TERRAIN = 3;

let nextId = 1;

/**
 * Collision geometry attached to a body.
 *
 * Common options:
 * - `offset`, `rotation`: placement relative to the body
 * - `friction` (0.6), `restitution` (0): surface response
 * - `isTrigger`: report overlaps without pushing anything
 * - `layer` (1), `mask` (all): bit masks; two shapes interact when each one's mask includes the other's layer
 */
export class Shape {
  constructor(type, { offset, rotation, friction = 0.6, restitution = 0, isTrigger = false, layer = 1, mask = 0xffffffff } = {}) {
    this.id = nextId++;
    this.type = type;
    this.offset = Vec3.from(offset);
    this.rotation = Quat.from(rotation);
    this.friction = friction;
    this.restitution = restitution;
    this.isTrigger = isTrigger;
    this.layer = layer;
    this.mask = mask;
    /** @type {import('./body.js').Body} */
    this.body = null;

    // World-space state, refreshed every step.
    this.center = new Vec3();
    /** Columns are the shape's world-space X, Y and Z axes. */
    this.axes = new Float64Array(9);
    this.min = new Vec3();
    this.max = new Vec3();
  }

  update(margin) {
    const b = this.body, c = this.center.copy(this.offset).applyQuat(b.rotation).add(b.position);
    writeAxes(this.axes, tmpQ.multiplyQuats(b.rotation, this.rotation));
    const e = this._extent(tmpE);
    this.min.set(c.x - e.x - margin, c.y - e.y - margin, c.z - e.z - margin);
    this.max.set(c.x + e.x + margin, c.y + e.y + margin, c.z + e.z + margin);
  }
}

const tmpQ = new Quat();
const tmpE = new Vec3();

export function writeAxes(m, q) {
  const { x, y, z, w } = q;
  m[0] = 1 - 2 * (y * y + z * z); m[1] = 2 * (x * y + w * z); m[2] = 2 * (x * z - w * y);
  m[3] = 2 * (x * y - w * z); m[4] = 1 - 2 * (x * x + z * z); m[5] = 2 * (y * z + w * x);
  m[6] = 2 * (x * z + w * y); m[7] = 2 * (y * z - w * x); m[8] = 1 - 2 * (x * x + y * y);
}

export class BoxShape extends Shape {
  /** `size` is the full width, height and depth. */
  constructor({ size = [1, 1, 1], ...rest } = {}) {
    super(BOX, rest);
    this.half = Vec3.from(size).scale(0.5);
  }
  get volume() { return 8 * this.half.x * this.half.y * this.half.z; }
  get innerRadius() { return Math.min(this.half.x, this.half.y, this.half.z); }

  /** Diagonal inertia about the shape's own center. */
  inertia(mass) {
    const { x, y, z } = this.half, k = mass / 3;
    return [k * (y * y + z * z), k * (x * x + z * z), k * (x * x + y * y)];
  }

  _extent(out) {
    const a = this.axes, { x, y, z } = this.half;
    return out.set(
      Math.abs(a[0]) * x + Math.abs(a[3]) * y + Math.abs(a[6]) * z,
      Math.abs(a[1]) * x + Math.abs(a[4]) * y + Math.abs(a[7]) * z,
      Math.abs(a[2]) * x + Math.abs(a[5]) * y + Math.abs(a[8]) * z,
    );
  }
}

export class SphereShape extends Shape {
  constructor({ radius = 0.5, ...rest } = {}) {
    super(SPHERE, rest);
    this.radius = radius;
  }
  get volume() { return (4 / 3) * Math.PI * this.radius ** 3; }
  get innerRadius() { return this.radius; }
  inertia(mass) {
    const i = 0.4 * mass * this.radius * this.radius;
    return [i, i, i];
  }
  _extent(out) { return out.set(this.radius, this.radius, this.radius); }
}

/**
 * Ground of any extent, described by a function instead of a mesh, for static bodies.
 * The function has to be smooth: collisions look at the slope as well as the height.
 */
export class TerrainShape extends Shape {
  /**
   * `height(x, z)` returns the ground level in world space. `maxHeight` is a level it never exceeds and
   * `maxSlope` a rise over run it never exceeds; both make queries faster.
   */
  constructor({ height, maxHeight = Infinity, maxSlope = 2, ...rest } = {}) {
    super(TERRAIN, rest);
    if (typeof height !== 'function') throw new Error('A terrain shape needs a height(x, z) function');
    this.height = height;
    this.maxHeight = maxHeight;
    this.maxSlope = maxSlope;
    this.min.set(-Infinity, -Infinity, -Infinity);
    this.max.set(Infinity, maxHeight, Infinity);
  }
  get volume() { return 0; }
  get innerRadius() { return Infinity; }
  update() {}

  /** Unit vector pointing out of the ground. */
  normal(x, z, out, h = this.height(x, z)) {
    const e = 0.05;
    return out.set(h - this.height(x + e, z), e, h - this.height(x, z + e)).normalize();
  }
}

export class CapsuleShape extends Shape {
  /** `height` is the full height along local Y, including both rounded ends. */
  constructor({ radius = 0.35, height = 1.8, ...rest } = {}) {
    super(CAPSULE, rest);
    this.radius = radius;
    /** Half the length of the inner segment. */
    this.halfSegment = Math.max(0, height / 2 - radius);
  }
  get volume() {
    const r = this.radius;
    return Math.PI * r * r * (2 * this.halfSegment + (4 / 3) * r);
  }
  get innerRadius() { return this.radius; }
  inertia(mass) {
    const r = this.radius, h = this.halfSegment * 2;
    const cyl = Math.PI * r * r * h, caps = (4 / 3) * Math.PI * r ** 3, density = mass / (cyl + caps);
    const mc = cyl * density, ms = caps * density;
    const y = 0.5 * mc * r * r + 0.4 * ms * r * r;
    const x = mc * ((h * h) / 12 + (r * r) / 4) + ms * (0.4 * r * r + (h * h) / 4 + (3 / 8) * h * r);
    return [x, y, x];
  }
  _extent(out) {
    const a = this.axes, h = this.halfSegment, r = this.radius;
    return out.set(Math.abs(a[3]) * h + r, Math.abs(a[4]) * h + r, Math.abs(a[5]) * h + r);
  }
}
