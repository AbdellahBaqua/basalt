/** 4x4 column-major matrix. Double precision, so that things stay steady far from the origin; WebGL needs a Float32Array. */
export class Mat4 {
  constructor() {
    this.m = new Float64Array(16);
    this.m[0] = this.m[5] = this.m[10] = this.m[15] = 1;
  }

  identity() {
    this.m.fill(0);
    this.m[0] = this.m[5] = this.m[10] = this.m[15] = 1;
    return this;
  }

  copy(o) { this.m.set(o.m); return this; }
  clone() { return new Mat4().copy(this); }

  /** Sets `this = a * b`. Either argument may be `this`. */
  multiplyMatrices(a, b) {
    const A = a.m, B = b.m, o = this.m;
    const a00 = A[0], a01 = A[1], a02 = A[2], a03 = A[3];
    const a10 = A[4], a11 = A[5], a12 = A[6], a13 = A[7];
    const a20 = A[8], a21 = A[9], a22 = A[10], a23 = A[11];
    const a30 = A[12], a31 = A[13], a32 = A[14], a33 = A[15];
    for (let i = 0; i < 16; i += 4) {
      const b0 = B[i], b1 = B[i + 1], b2 = B[i + 2], b3 = B[i + 3];
      o[i] = a00 * b0 + a10 * b1 + a20 * b2 + a30 * b3;
      o[i + 1] = a01 * b0 + a11 * b1 + a21 * b2 + a31 * b3;
      o[i + 2] = a02 * b0 + a12 * b1 + a22 * b2 + a32 * b3;
      o[i + 3] = a03 * b0 + a13 * b1 + a23 * b2 + a33 * b3;
    }
    return this;
  }

  multiply(b) { return this.multiplyMatrices(this, b); }

  /** Builds translation * rotation * scale. */
  compose(p, q, s) {
    const m = this.m;
    const x2 = q.x + q.x, y2 = q.y + q.y, z2 = q.z + q.z;
    const xx = q.x * x2, xy = q.x * y2, xz = q.x * z2;
    const yy = q.y * y2, yz = q.y * z2, zz = q.z * z2;
    const wx = q.w * x2, wy = q.w * y2, wz = q.w * z2;
    m[0] = (1 - yy - zz) * s.x; m[1] = (xy + wz) * s.x; m[2] = (xz - wy) * s.x; m[3] = 0;
    m[4] = (xy - wz) * s.y; m[5] = (1 - xx - zz) * s.y; m[6] = (yz + wx) * s.y; m[7] = 0;
    m[8] = (xz + wy) * s.z; m[9] = (yz - wx) * s.z; m[10] = (1 - xx - yy) * s.z; m[11] = 0;
    m[12] = p.x; m[13] = p.y; m[14] = p.z; m[15] = 1;
    return this;
  }

  /** Splits a translation-rotation-scale matrix back into its parts. */
  decompose(p, q, s) {
    const m = this.m;
    let sx = Math.hypot(m[0], m[1], m[2]);
    const sy = Math.hypot(m[4], m[5], m[6]);
    const sz = Math.hypot(m[8], m[9], m[10]);
    const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
    if (det < 0) sx = -sx;
    p.set(m[12], m[13], m[14]);
    s.set(sx, sy, sz);
    const ix = 1 / (sx || 1), iy = 1 / (sy || 1), iz = 1 / (sz || 1);
    q.setFromBasis(
      { x: m[0] * ix, y: m[1] * ix, z: m[2] * ix },
      { x: m[4] * iy, y: m[5] * iy, z: m[6] * iy },
      { x: m[8] * iz, y: m[9] * iz, z: m[10] * iz },
    ).normalize();
    return this;
  }

  /** Sets `this = inverse(src)`. A singular matrix gives identity. */
  invertFrom(src) {
    const m = src.m, o = this.m;
    const a00 = m[0], a01 = m[1], a02 = m[2], a03 = m[3];
    const a10 = m[4], a11 = m[5], a12 = m[6], a13 = m[7];
    const a20 = m[8], a21 = m[9], a22 = m[10], a23 = m[11];
    const a30 = m[12], a31 = m[13], a32 = m[14], a33 = m[15];
    const b00 = a00 * a11 - a01 * a10, b01 = a00 * a12 - a02 * a10, b02 = a00 * a13 - a03 * a10;
    const b03 = a01 * a12 - a02 * a11, b04 = a01 * a13 - a03 * a11, b05 = a02 * a13 - a03 * a12;
    const b06 = a20 * a31 - a21 * a30, b07 = a20 * a32 - a22 * a30, b08 = a20 * a33 - a23 * a30;
    const b09 = a21 * a32 - a22 * a31, b10 = a21 * a33 - a23 * a31, b11 = a22 * a33 - a23 * a32;
    let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06;
    if (!det) return this.identity();
    det = 1 / det;
    o[0] = (a11 * b11 - a12 * b10 + a13 * b09) * det;
    o[1] = (a02 * b10 - a01 * b11 - a03 * b09) * det;
    o[2] = (a31 * b05 - a32 * b04 + a33 * b03) * det;
    o[3] = (a22 * b04 - a21 * b05 - a23 * b03) * det;
    o[4] = (a12 * b08 - a10 * b11 - a13 * b07) * det;
    o[5] = (a00 * b11 - a02 * b08 + a03 * b07) * det;
    o[6] = (a32 * b02 - a30 * b05 - a33 * b01) * det;
    o[7] = (a20 * b05 - a22 * b02 + a23 * b01) * det;
    o[8] = (a10 * b10 - a11 * b08 + a13 * b06) * det;
    o[9] = (a01 * b08 - a00 * b10 - a03 * b06) * det;
    o[10] = (a30 * b04 - a31 * b02 + a33 * b00) * det;
    o[11] = (a21 * b02 - a20 * b04 - a23 * b00) * det;
    o[12] = (a11 * b07 - a10 * b09 - a12 * b06) * det;
    o[13] = (a00 * b09 - a01 * b07 + a02 * b06) * det;
    o[14] = (a31 * b01 - a30 * b03 - a32 * b00) * det;
    o[15] = (a20 * b03 - a21 * b01 + a22 * b00) * det;
    return this;
  }

  /** `fovY` is in radians. */
  perspective(fovY, aspect, near, far) {
    const f = 1 / Math.tan(fovY / 2), nf = 1 / (near - far), m = this.m;
    m.fill(0);
    m[0] = f / aspect;
    m[5] = f;
    m[10] = (far + near) * nf;
    m[11] = -1;
    m[14] = 2 * far * near * nf;
    return this;
  }

  orthographic(left, right, bottom, top, near, far) {
    const lr = 1 / (left - right), bt = 1 / (bottom - top), nf = 1 / (near - far), m = this.m;
    m.fill(0);
    m[0] = -2 * lr;
    m[5] = -2 * bt;
    m[10] = 2 * nf;
    m[12] = (left + right) * lr;
    m[13] = (top + bottom) * bt;
    m[14] = (far + near) * nf;
    m[15] = 1;
    return this;
  }
}

/** Six inward-facing planes taken from a view-projection matrix. */
export class Frustum {
  constructor() {
    this.planes = new Float32Array(24);
  }

  setFromMatrix(mat) {
    const m = mat.m, p = this.planes;
    for (let i = 0; i < 6; i++) {
      const row = i >> 1, sign = i & 1 ? -1 : 1, o = i * 4;
      const a = m[3] + sign * m[row], b = m[7] + sign * m[4 + row], c = m[11] + sign * m[8 + row], d = m[15] + sign * m[12 + row];
      const inv = 1 / (Math.hypot(a, b, c) || 1);
      p[o] = a * inv; p[o + 1] = b * inv; p[o + 2] = c * inv; p[o + 3] = d * inv;
    }
    return this;
  }

  intersectsSphere(x, y, z, radius) {
    const p = this.planes;
    for (let o = 0; o < 24; o += 4) {
      if (p[o] * x + p[o + 1] * y + p[o + 2] * z + p[o + 3] < -radius) return false;
    }
    return true;
  }
}
