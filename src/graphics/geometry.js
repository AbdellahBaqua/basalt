import { Vec3 } from '../math/vec3.js';

let nextId = 1;

/**
 * Triangle mesh data. It lives on the CPU; the renderer uploads it the first time it is drawn.
 * After changing the arrays, call `markDirty()`.
 */
export class Geometry {
  /**
   * @param {{positions: ArrayLike<number>, normals?: ArrayLike<number>, uvs?: ArrayLike<number>, colors?: ArrayLike<number>,
   *   joints?: ArrayLike<number>, weights?: ArrayLike<number>, indices?: ArrayLike<number>}} data
   * `colors` are linear RGBA. Missing normals are computed.
   */
  constructor({ positions, normals, uvs, colors, joints, weights, indices }) {
    this.id = nextId++;
    this.version = 0;
    this.positions = toTyped(positions, Float32Array);
    this.vertexCount = this.positions.length / 3;
    this.indices = indices ? (this.vertexCount > 65535 ? toTyped(indices, Uint32Array) : toTyped(indices, Uint16Array)) : null;
    this.uvs = uvs ? toTyped(uvs, Float32Array) : null;
    this.colors = colors ? toTyped(colors, Float32Array) : null;
    this.joints = joints ? toTyped(joints, Uint16Array) : null;
    this.weights = weights ? toTyped(weights, Float32Array) : null;
    this.normals = normals ? toTyped(normals, Float32Array) : this.computeNormals();
    this.computeBounds();
  }

  get triangleCount() { return (this.indices ? this.indices.length : this.vertexCount) / 3; }

  markDirty() {
    this.version++;
    this.computeBounds();
  }

  computeBounds() {
    const p = this.positions, min = new Vec3(Infinity, Infinity, Infinity), max = new Vec3(-Infinity, -Infinity, -Infinity);
    for (let i = 0; i < p.length; i += 3) {
      min.x = Math.min(min.x, p[i]); max.x = Math.max(max.x, p[i]);
      min.y = Math.min(min.y, p[i + 1]); max.y = Math.max(max.y, p[i + 1]);
      min.z = Math.min(min.z, p[i + 2]); max.z = Math.max(max.z, p[i + 2]);
    }
    this.min = min;
    this.max = max;
    this.center = new Vec3().lerpVectors(min, max, 0.5);
    let r = 0;
    for (let i = 0; i < p.length; i += 3) {
      r = Math.max(r, (p[i] - this.center.x) ** 2 + (p[i + 1] - this.center.y) ** 2 + (p[i + 2] - this.center.z) ** 2);
    }
    this.radius = Math.sqrt(r);
  }

  /** Smooth normals, weighted by triangle area. */
  computeNormals() {
    const p = this.positions, n = new Float32Array(p.length), idx = this.indices;
    const count = idx ? idx.length : this.vertexCount;
    const a = new Vec3(), b = new Vec3(), c = new Vec3();
    for (let i = 0; i < count; i += 3) {
      const [i0, i1, i2] = (idx ? [idx[i], idx[i + 1], idx[i + 2]] : [i, i + 1, i + 2]).map((v) => v * 3);
      a.set(p[i0], p[i0 + 1], p[i0 + 2]);
      b.set(p[i1], p[i1 + 1], p[i1 + 2]).sub(a);
      c.set(p[i2], p[i2 + 1], p[i2 + 2]).sub(a);
      b.cross(c);
      for (const k of [i0, i1, i2]) { n[k] += b.x; n[k + 1] += b.y; n[k + 2] += b.z; }
    }
    for (let i = 0; i < n.length; i += 3) {
      const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1;
      n[i] /= l; n[i + 1] /= l; n[i + 2] /= l;
    }
    return n;
  }

  /** Joins several geometries into one, so they draw in a single call. Indices are required. */
  static merge(list) {
    const positions = [], normals = [], uvs = [], indices = [];
    let base = 0;
    for (const g of list) {
      for (const v of g.positions) positions.push(v);
      for (const v of g.normals) normals.push(v);
      for (const v of g.uvs ?? new Float32Array(g.vertexCount * 2)) uvs.push(v);
      for (const i of g.indices) indices.push(i + base);
      base += g.vertexCount;
    }
    return new Geometry({ positions, normals, uvs, indices });
  }

  /** Returns a copy moved, turned and scaled by a matrix, for use with `merge`. */
  transformed(matrix) {
    const positions = new Float32Array(this.positions.length), v = new Vec3();
    for (let i = 0; i < positions.length; i += 3) {
      v.set(this.positions[i], this.positions[i + 1], this.positions[i + 2]).applyMat4(matrix);
      positions[i] = v.x; positions[i + 1] = v.y; positions[i + 2] = v.z;
    }
    const m = matrix.m, normals = new Float32Array(this.normals.length);
    const s = [0, 4, 8].map((c) => 1 / (m[c] ** 2 + m[c + 1] ** 2 + m[c + 2] ** 2));
    for (let i = 0; i < normals.length; i += 3) {
      const x = this.normals[i] * s[0], y = this.normals[i + 1] * s[1], z = this.normals[i + 2] * s[2];
      v.set(m[0] * x + m[4] * y + m[8] * z, m[1] * x + m[5] * y + m[9] * z, m[2] * x + m[6] * y + m[10] * z).normalize();
      normals[i] = v.x; normals[i + 1] = v.y; normals[i + 2] = v.z;
    }
    return new Geometry({ positions, normals, uvs: this.uvs, indices: this.indices });
  }

  /** `size` is the full width, height and depth. */
  static box(size = [1, 1, 1]) { return Geometry.roundedBox(size, 0, 1); }

  /** A box with rounded edges, which catch the light far better than sharp ones. */
  static roundedBox(size = [1, 1, 1], radius = 0.05, segments = 3) {
    const h = Vec3.from(size).scale(0.5);
    radius = Math.min(radius, h.x, h.y, h.z);
    const positions = [], normals = [], uvs = [], indices = [];
    // Each face is a grid whose lines bunch up in the corners, where the rounding is.
    const steps = radius > 0
      ? (half) => [
        ...Array.from({ length: segments + 1 }, (_, i) => -half + radius - radius * Math.tan((Math.PI / 4) * (1 - i / segments))),
        ...Array.from({ length: segments + 1 }, (_, i) => half - radius + radius * Math.tan((Math.PI / 4) * (i / segments))),
      ]
      : (half) => [-half, half];
    const p = new Vec3(), inner = new Vec3(), n = new Vec3();
    for (const [axis, sign] of [['x', 1], ['x', -1], ['y', 1], ['y', -1], ['z', 1], ['z', -1]]) {
      const [u, v] = { x: ['z', 'y'], y: ['x', 'z'], z: ['x', 'y'] }[axis];
      const us = steps(h[u]), vs = steps(h[v]), base = positions.length / 3;
      for (const b of vs) {
        for (const a of us) {
          p[axis] = sign * h[axis]; p[u] = a; p[v] = b;
          if (radius > 0) {
            inner.set(clampTo(p.x, h.x - radius), clampTo(p.y, h.y - radius), clampTo(p.z, h.z - radius));
            n.subVectors(p, inner).normalize();
            p.copy(inner).addScaled(n, radius);
          } else {
            n.set(0, 0, 0)[axis] = sign;
          }
          positions.push(p.x, p.y, p.z);
          normals.push(n.x, n.y, n.z);
          const du = a / (2 * h[u]) + 0.5, dv = b / (2 * h[v]) + 0.5;
          uvs.push((axis === 'x' ? -sign : axis === 'z' ? sign : 1) > 0 ? du : 1 - du, axis === 'y' && sign > 0 ? 1 - dv : dv);
        }
      }
      // The winding has to face outward on all six sides.
      const flip = (axis === 'z') === (sign < 0);
      for (let j = 0; j < vs.length - 1; j++) {
        for (let i = 0; i < us.length - 1; i++) {
          const a = base + j * us.length + i, b = a + 1, c = a + us.length, d = c + 1;
          if (flip) indices.push(a, c, b, b, c, d);
          else indices.push(a, b, c, b, d, c);
        }
      }
    }
    return new Geometry({ positions, normals, uvs, indices });
  }

  static sphere(radius = 0.5, segments = 32) {
    const rings = Math.max(2, segments >> 1);
    return lathe(Array.from({ length: rings + 1 }, (_, i) => {
      const a = Math.PI * (i / rings), y = Math.cos(a), r = i === 0 || i === rings ? 0 : Math.sin(a);
      return [r * radius, y * radius, r, y, i / rings];
    }), segments);
  }

  /** `height` includes both rounded ends. */
  static capsule(radius = 0.35, height = 1.8, segments = 24) {
    const h = Math.max(0, height / 2 - radius), rings = Math.max(2, segments >> 2), profile = [];
    const arc = (radius * Math.PI) / 2, total = 2 * arc + 2 * h;
    for (let i = 0; i <= rings; i++) {
      const a = (Math.PI / 2) * (i / rings), r = i === 0 ? 0 : Math.sin(a);
      profile.push([r * radius, h + Math.cos(a) * radius, r, Math.cos(a), (arc * i) / rings / total]);
    }
    for (let i = 0; i <= rings; i++) {
      const a = (Math.PI / 2) * (1 + i / rings), r = i === rings ? 0 : Math.sin(a);
      profile.push([r * radius, -h + Math.cos(a) * radius, r, Math.cos(a), (arc + 2 * h + (arc * i) / rings) / total]);
    }
    return lathe(profile, segments);
  }

  /** Different top and bottom radii make a cone or a tapered column. */
  static cylinder(radiusTop = 0.5, radiusBottom = 0.5, height = 1, segments = 32) {
    const h = height / 2, slope = Math.hypot(height, radiusBottom - radiusTop) || 1;
    const nr = height / slope, ny = (radiusBottom - radiusTop) / slope, profile = [];
    // Points are doubled at the rims so that the edges stay crisp.
    if (radiusTop > 0) profile.push([0, h, 0, 1, 0], [radiusTop, h, 0, 1, 0.1]);
    profile.push([radiusTop, h, nr, ny, 0.1], [radiusBottom, -h, nr, ny, 0.9]);
    if (radiusBottom > 0) profile.push([radiusBottom, -h, 0, -1, 0.9], [0, -h, 0, -1, 1]);
    return lathe(profile, segments);
  }

  static cone(radius = 0.5, height = 1, segments = 32) { return Geometry.cylinder(0, radius, height, segments); }

  /** Flat square in the XZ plane, facing up. */
  static plane(width = 1, depth = width, segments = 1) {
    const positions = [], normals = [], uvs = [], indices = [], n = segments + 1;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        positions.push((i / segments - 0.5) * width, 0, (j / segments - 0.5) * depth);
        normals.push(0, 1, 0);
        uvs.push(i / segments, 1 - j / segments);
      }
    }
    for (let j = 0; j < segments; j++) {
      for (let i = 0; i < segments; i++) {
        const a = j * n + i;
        indices.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
      }
    }
    return new Geometry({ positions, normals, uvs, indices });
  }

  /** Ring lying in the XZ plane. */
  static torus(radius = 0.5, tube = 0.15, segments = 48, tubeSegments = 16) {
    return lathe(Array.from({ length: tubeSegments + 1 }, (_, i) => {
      const a = -(i / tubeSegments) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      return [radius + c * tube, s * tube, c, s, i / tubeSegments];
    }), segments);
  }
}

const clampTo = (v, limit) => Math.max(-limit, Math.min(limit, v));
const toTyped = (data, Type) => (data instanceof Type ? data : new Type(data));

/** Spins a profile of `[radius, y, normalRadial, normalY, v]` points, listed top to bottom, around Y. */
function lathe(profile, segments) {
  const positions = [], normals = [], uvs = [], indices = [], n = segments + 1;
  for (const [r, y, nr, ny, v] of profile) {
    for (let i = 0; i < n; i++) {
      const a = (i / segments) * Math.PI * 2, s = Math.sin(a), c = Math.cos(a);
      positions.push(r * s, y, r * c);
      normals.push(nr * s, ny, nr * c);
      uvs.push(i / segments, 1 - v);
    }
  }
  for (let j = 0; j < profile.length - 1; j++) {
    const [r0, y0] = profile[j], [r1, y1] = profile[j + 1];
    if (r0 === r1 && y0 === y1) continue;
    for (let i = 0; i < segments; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      if (r0 > 0) indices.push(a, c, b);
      if (r1 > 0) indices.push(b, c, d);
    }
  }
  return new Geometry({ positions, normals, uvs, indices });
}
