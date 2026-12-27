const DEG = Math.PI / 180;

/** Unit quaternion rotation. Methods modify `this` and return it. */
export class Quat {
  constructor(x = 0, y = 0, z = 0, w = 1) {
    this.x = x;
    this.y = y;
    this.z = z;
    this.w = w;
  }

  /** Accepts a Quat, `[pitch, yaw, roll]` in degrees, or `[x, y, z, w]`. */
  static from(v) {
    if (v === undefined || v === null) return new Quat();
    if (Array.isArray(v) || ArrayBuffer.isView(v)) {
      return v.length === 4 ? new Quat(v[0], v[1], v[2], v[3]) : new Quat().setEuler(v[0] * DEG, v[1] * DEG, v[2] * DEG);
    }
    return new Quat(v.x, v.y, v.z, v.w);
  }

  set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  copy(q) { this.x = q.x; this.y = q.y; this.z = q.z; this.w = q.w; return this; }
  clone() { return new Quat(this.x, this.y, this.z, this.w); }
  identity() { return this.set(0, 0, 0, 1); }

  /** `axis` must be normalized; `angle` is in radians. */
  setAxisAngle(axis, angle) {
    const s = Math.sin(angle / 2);
    return this.set(axis.x * s, axis.y * s, axis.z * s, Math.cos(angle / 2));
  }

  /** Radians, applied roll (Z), then pitch (X), then yaw (Y): the usual camera order. */
  setEuler(pitch, yaw, roll = 0) {
    const cx = Math.cos(pitch / 2), sx = Math.sin(pitch / 2);
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
    const cz = Math.cos(roll / 2), sz = Math.sin(roll / 2);
    return this.set(
      sx * cy * cz + cx * sy * sz,
      cx * sy * cz - sx * cy * sz,
      cx * cy * sz - sx * sy * cz,
      cx * cy * cz + sx * sy * sz,
    );
  }

  multiply(q) { return this.multiplyQuats(this, q); }
  premultiply(q) { return this.multiplyQuats(q, this); }
  multiplyQuats(a, b) {
    const x = a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y;
    const y = a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x;
    const z = a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w;
    const w = a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z;
    return this.set(x, y, z, w);
  }

  /** Inverse of a unit quaternion. */
  invert() { this.x = -this.x; this.y = -this.y; this.z = -this.z; return this; }

  dot(q) { return this.x * q.x + this.y * q.y + this.z * q.z + this.w * q.w; }

  normalize() {
    const l = Math.hypot(this.x, this.y, this.z, this.w);
    if (l < 1e-12) return this.identity();
    const i = 1 / l;
    return this.set(this.x * i, this.y * i, this.z * i, this.w * i);
  }

  slerp(q, t) { return this.slerpQuats(this, q, t); }
  slerpQuats(a, b, t) {
    let { x, y, z, w } = b;
    let cos = a.x * x + a.y * y + a.z * z + a.w * w;
    if (cos < 0) { cos = -cos; x = -x; y = -y; z = -z; w = -w; }
    let s0 = 1 - t, s1 = t;
    if (cos < 0.9995) {
      const theta = Math.acos(cos), inv = 1 / Math.sin(theta);
      s0 = Math.sin((1 - t) * theta) * inv;
      s1 = Math.sin(t * theta) * inv;
    }
    this.set(a.x * s0 + x * s1, a.y * s0 + y * s1, a.z * s0 + z * s1, a.w * s0 + w * s1);
    return this.normalize();
  }

  /** Builds a rotation from three orthonormal basis vectors (the rotated X, Y and Z axes). */
  setFromBasis(x, y, z) {
    const m00 = x.x, m10 = x.y, m20 = x.z;
    const m01 = y.x, m11 = y.y, m21 = y.z;
    const m02 = z.x, m12 = z.y, m22 = z.z;
    const trace = m00 + m11 + m22;
    if (trace > 0) {
      const s = 0.5 / Math.sqrt(trace + 1);
      return this.set((m21 - m12) * s, (m02 - m20) * s, (m10 - m01) * s, 0.25 / s);
    }
    if (m00 > m11 && m00 > m22) {
      const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
      return this.set(0.25 * s, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s);
    }
    if (m11 > m22) {
      const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
      return this.set((m01 + m10) / s, 0.25 * s, (m12 + m21) / s, (m02 - m20) / s);
    }
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    return this.set((m02 + m20) / s, (m12 + m21) / s, 0.25 * s, (m10 - m01) / s);
  }

  /** Orients -Z (the engine's forward) along `dir`, keeping +Y as close to `up` as possible. */
  setLookDirection(dir, up = { x: 0, y: 1, z: 0 }) {
    const l = Math.hypot(dir.x, dir.y, dir.z);
    if (l < 1e-9) return this;
    const z = { x: -dir.x / l, y: -dir.y / l, z: -dir.z / l };
    let x = { x: up.y * z.z - up.z * z.y, y: up.z * z.x - up.x * z.z, z: up.x * z.y - up.y * z.x };
    let xl = Math.hypot(x.x, x.y, x.z);
    if (xl < 1e-6) {
      // Looking straight along `up`: any perpendicular axis will do.
      x = Math.abs(z.x) < 0.9 ? { x: 0, y: z.z, z: -z.y } : { x: -z.z, y: 0, z: z.x };
      xl = Math.hypot(x.x, x.y, x.z);
    }
    x.x /= xl; x.y /= xl; x.z /= xl;
    const y = { x: z.y * x.z - z.z * x.y, y: z.z * x.x - z.x * x.z, z: z.x * x.y - z.y * x.x };
    return this.setFromBasis(x, y, z);
  }

  /** Advances the rotation by a world-space angular velocity (rad/s). */
  integrate(wx, wy, wz, dt) {
    const h = dt * 0.5, { x, y, z, w } = this;
    this.x += h * (wx * w + wy * z - wz * y);
    this.y += h * (wy * w + wz * x - wx * z);
    this.z += h * (wz * w + wx * y - wy * x);
    this.w += h * (-wx * x - wy * y - wz * z);
    return this.normalize();
  }

  toArray() { return [this.x, this.y, this.z, this.w]; }
}
