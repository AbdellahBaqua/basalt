/**
 * Mutable 3-component vector. Methods modify `this` and return it, so calls chain;
 * use `clone()` when you need to keep the original.
 */
export class Vec3 {
  constructor(x = 0, y = 0, z = 0) {
    this.x = x;
    this.y = y;
    this.z = z;
  }

  /** Accepts a Vec3, `{x, y, z}`, `[x, y, z]`, or a single number for all three. */
  static from(v) {
    if (v === undefined || v === null) return new Vec3();
    if (typeof v === 'number') return new Vec3(v, v, v);
    if (Array.isArray(v) || ArrayBuffer.isView(v)) return new Vec3(v[0], v[1], v[2]);
    return new Vec3(v.x, v.y, v.z);
  }

  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { this.x = v.x; this.y = v.y; this.z = v.z; return this; }
  clone() { return new Vec3(this.x, this.y, this.z); }

  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  mul(v) { this.x *= v.x; this.y *= v.y; this.z *= v.z; return this; }
  scale(s) { this.x *= s; this.y *= s; this.z *= s; return this; }
  addScaled(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  negate() { this.x = -this.x; this.y = -this.y; this.z = -this.z; return this; }

  subVectors(a, b) { this.x = a.x - b.x; this.y = a.y - b.y; this.z = a.z - b.z; return this; }

  dot(v) { return this.x * v.x + this.y * v.y + this.z * v.z; }

  cross(v) { return this.crossVectors(this, v); }
  crossVectors(a, b) {
    const x = a.y * b.z - a.z * b.y;
    const y = a.z * b.x - a.x * b.z;
    const z = a.x * b.y - a.y * b.x;
    this.x = x; this.y = y; this.z = z;
    return this;
  }

  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  length() { return Math.sqrt(this.lengthSq()); }

  /** Normalizes in place. A zero vector stays zero. */
  normalize() {
    const l = this.length();
    return l > 1e-12 ? this.scale(1 / l) : this;
  }

  clampLength(max) {
    const l = this.length();
    return l > max ? this.scale(max / l) : this;
  }

  distanceTo(v) { return Math.sqrt(this.distanceToSq(v)); }
  distanceToSq(v) {
    const x = this.x - v.x, y = this.y - v.y, z = this.z - v.z;
    return x * x + y * y + z * z;
  }

  lerp(v, t) {
    this.x += (v.x - this.x) * t;
    this.y += (v.y - this.y) * t;
    this.z += (v.z - this.z) * t;
    return this;
  }
  lerpVectors(a, b, t) {
    this.x = a.x + (b.x - a.x) * t;
    this.y = a.y + (b.y - a.y) * t;
    this.z = a.z + (b.z - a.z) * t;
    return this;
  }

  min(v) { this.x = Math.min(this.x, v.x); this.y = Math.min(this.y, v.y); this.z = Math.min(this.z, v.z); return this; }
  max(v) { this.x = Math.max(this.x, v.x); this.y = Math.max(this.y, v.y); this.z = Math.max(this.z, v.z); return this; }

  /** Rotates by a unit quaternion. */
  applyQuat(q) {
    const { x, y, z } = this;
    const tx = 2 * (q.y * z - q.z * y);
    const ty = 2 * (q.z * x - q.x * z);
    const tz = 2 * (q.x * y - q.y * x);
    this.x = x + q.w * tx + q.y * tz - q.z * ty;
    this.y = y + q.w * ty + q.z * tx - q.x * tz;
    this.z = z + q.w * tz + q.x * ty - q.y * tx;
    return this;
  }

  /** Transforms as a point, including the perspective divide. */
  applyMat4(mat) {
    const m = mat.m, { x, y, z } = this;
    const w = m[3] * x + m[7] * y + m[11] * z + m[15];
    const iw = w === 1 || w === 0 ? 1 : 1 / w;
    this.x = (m[0] * x + m[4] * y + m[8] * z + m[12]) * iw;
    this.y = (m[1] * x + m[5] * y + m[9] * z + m[13]) * iw;
    this.z = (m[2] * x + m[6] * y + m[10] * z + m[14]) * iw;
    return this;
  }

  equals(v, epsilon = 0) {
    return Math.abs(this.x - v.x) <= epsilon && Math.abs(this.y - v.y) <= epsilon && Math.abs(this.z - v.z) <= epsilon;
  }

  toArray() { return [this.x, this.y, this.z]; }
}
