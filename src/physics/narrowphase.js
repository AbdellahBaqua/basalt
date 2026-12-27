import { BOX, SPHERE, TERRAIN } from './shapes.js';
import { Vec3 } from '../math/vec3.js';

/**
 * Shapes closer than this produce contacts before they touch. The solver uses the gap to let
 * them close it exactly within one step, which keeps resting contacts from flickering.
 */
export const CONTACT_MARGIN = 0.02;

/**
 * Collects contact points for one pair. Normals point from the first shape to the second;
 * `sep` is the gap between surfaces, negative when they overlap.
 */
export class Manifold {
  constructor() {
    this.points = [];
    this.count = 0;
  }
  reset() { this.count = 0; }
  add(x, y, z, nx, ny, nz, sep) {
    const p = (this.points[this.count] ??= {});
    this.count++;
    p.x = x; p.y = y; p.z = z;
    p.nx = nx; p.ny = ny; p.nz = nz;
    p.sep = sep;
  }
}

/** Fills `out` with contacts between `a` and `b`, which must satisfy `a.type <= b.type`. */
export function collide(a, b, out) {
  out.reset();
  if (b.type === TERRAIN) {
    onTerrain(a, b, out);
  } else if (a.type === BOX) {
    if (b.type === BOX) boxBox(a, b, out);
    else if (b.type === SPHERE) boxSphere(a, b.center.x, b.center.y, b.center.z, b.radius, out);
    else boxCapsule(a, b, out);
  } else if (a.type === SPHERE) {
    if (b.type === SPHERE) {
      sphereSphere(a.center.x, a.center.y, a.center.z, a.radius, b.center.x, b.center.y, b.center.z, b.radius, out);
    } else {
      sphereCapsule(a, b, out);
    }
  } else {
    capsuleCapsule(a, b, out);
  }
  return out.count > 0;
}

function sphereSphere(ax, ay, az, ar, bx, by, bz, br, out) {
  let nx = bx - ax, ny = by - ay, nz = bz - az;
  const d = Math.sqrt(nx * nx + ny * ny + nz * nz), sep = d - ar - br;
  if (sep > CONTACT_MARGIN) return;
  if (d > 1e-9) { nx /= d; ny /= d; nz /= d; } else { nx = 0; ny = 1; nz = 0; }
  const k = ar + sep * 0.5;
  out.add(ax + nx * k, ay + ny * k, az + nz * k, nx, ny, nz, sep);
}

function boxSphere(box, sx, sy, sz, r, out) {
  const R = box.axes, h = box.half, c = box.center;
  const dx = sx - c.x, dy = sy - c.y, dz = sz - c.z;
  const lx = dx * R[0] + dy * R[1] + dz * R[2];
  const ly = dx * R[3] + dy * R[4] + dz * R[5];
  const lz = dx * R[6] + dy * R[7] + dz * R[8];
  let px = Math.max(-h.x, Math.min(h.x, lx));
  let py = Math.max(-h.y, Math.min(h.y, ly));
  let pz = Math.max(-h.z, Math.min(h.z, lz));
  let nx = lx - px, ny = ly - py, nz = lz - pz, sep;
  const d2 = nx * nx + ny * ny + nz * nz;
  if (d2 > 1e-14) {
    const d = Math.sqrt(d2);
    sep = d - r;
    if (sep > CONTACT_MARGIN) return;
    nx /= d; ny /= d; nz /= d;
  } else {
    // The center is inside the box: leave through the nearest face.
    const ex = h.x - Math.abs(lx), ey = h.y - Math.abs(ly), ez = h.z - Math.abs(lz);
    nx = ny = nz = 0;
    if (ex < ey && ex < ez) { nx = lx < 0 ? -1 : 1; px = nx * h.x; sep = -ex - r; }
    else if (ey < ez) { ny = ly < 0 ? -1 : 1; py = ny * h.y; sep = -ey - r; }
    else { nz = lz < 0 ? -1 : 1; pz = nz * h.z; sep = -ez - r; }
  }
  out.add(
    c.x + R[0] * px + R[3] * py + R[6] * pz,
    c.y + R[1] * px + R[4] * py + R[7] * pz,
    c.z + R[2] * px + R[5] * py + R[8] * pz,
    R[0] * nx + R[3] * ny + R[6] * nz,
    R[1] * nx + R[4] * ny + R[7] * nz,
    R[2] * nx + R[5] * ny + R[8] * nz,
    sep,
  );
}

function sphereCapsule(s, cap, out) {
  const c = cap.center, ux = cap.axes[3], uy = cap.axes[4], uz = cap.axes[5], h = cap.halfSegment;
  const t = Math.max(-h, Math.min(h, (s.center.x - c.x) * ux + (s.center.y - c.y) * uy + (s.center.z - c.z) * uz));
  sphereSphere(s.center.x, s.center.y, s.center.z, s.radius, c.x + ux * t, c.y + uy * t, c.z + uz * t, cap.radius, out);
}

function capsuleCapsule(a, b, out) {
  const A = a.center, B = b.center;
  const ux = a.axes[3], uy = a.axes[4], uz = a.axes[5], ha = a.halfSegment;
  const vx = b.axes[3], vy = b.axes[4], vz = b.axes[5], hb = b.halfSegment;
  const dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z;
  const uv = ux * vx + uy * vy + uz * vz, du = dx * ux + dy * uy + dz * uz, dv = dx * vx + dy * vy + dz * vz;
  const denom = 1 - uv * uv;
  const at = (s, t) => sphereSphere(
    A.x + ux * s, A.y + uy * s, A.z + uz * s, a.radius,
    B.x + vx * t, B.y + vy * t, B.z + vz * t, b.radius, out,
  );
  const clampB = (s) => Math.max(-hb, Math.min(hb, s * uv - dv));

  if (denom < 1e-3) {
    // Nearly parallel: contacts at both ends of the shared stretch stop them from rocking.
    const e = Math.abs(uv) * hb, lo = Math.max(-ha, du - e), hi = Math.min(ha, du + e);
    if (hi - lo > 1e-3) {
      at(lo, clampB(lo));
      at(hi, clampB(hi));
      return;
    }
  }
  let s = denom > 1e-9 ? (du - uv * dv) / denom : du;
  s = Math.max(-ha, Math.min(ha, s));
  const t = clampB(s);
  s = Math.max(-ha, Math.min(ha, t * uv + du));
  at(s, t);
}

function boxCapsule(box, cap, out) {
  const c = cap.center, ux = cap.axes[3], uy = cap.axes[4], uz = cap.axes[5], h = cap.halfSegment, r = cap.radius;
  const at = (t) => boxSphere(box, c.x + ux * t, c.y + uy * t, c.z + uz * t, r, out);
  // The distance from a point on the segment to a box is convex in t, so a ternary search finds the minimum.
  let lo = -h, hi = h;
  for (let i = 0; i < 16; i++) {
    const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
    if (boxDistanceSq(box, c.x + ux * m1, c.y + uy * m1, c.z + uz * m1) <= boxDistanceSq(box, c.x + ux * m2, c.y + uy * m2, c.z + uz * m2)) hi = m2;
    else lo = m1;
  }
  const t = (lo + hi) / 2;
  at(-h);
  if (h > 1e-6) at(h);
  if (t > -h * 0.9 && t < h * 0.9) at(t);
}

function boxDistanceSq(box, x, y, z) {
  const R = box.axes, h = box.half, dx = x - box.center.x, dy = y - box.center.y, dz = z - box.center.z;
  const ex = Math.max(0, Math.abs(dx * R[0] + dy * R[1] + dz * R[2]) - h.x);
  const ey = Math.max(0, Math.abs(dx * R[3] + dy * R[4] + dz * R[5]) - h.y);
  const ez = Math.max(0, Math.abs(dx * R[6] + dy * R[7] + dz * R[8]) - h.z);
  return ex * ex + ey * ey + ez * ez;
}

// ---- Anything against terrain ----

const n1 = new Vec3();
const LOOK_AHEAD = 1 / 60;

function onTerrain(s, ground, out) {
  const c = s.center, R = s.axes;
  if (s.type === SPHERE) {
    ballOnTerrain(c.x, c.y, c.z, s.radius, s.body, ground, out);
  } else if (s.type === BOX) {
    const { x: hx, y: hy, z: hz } = s.half;
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? hx : -hx, y = i & 2 ? hy : -hy, z = i & 4 ? hz : -hz;
      ballOnTerrain(c.x + R[0] * x + R[3] * y + R[6] * z, c.y + R[1] * x + R[4] * y + R[7] * z, c.z + R[2] * x + R[5] * y + R[8] * z, 0, s.body, ground, out);
    }
  } else {
    const h = s.halfSegment;
    for (const t of [-h, h]) ballOnTerrain(c.x + R[3] * t, c.y + R[4] * t, c.z + R[5] * t, s.radius, s.body, ground, out);
  }
}

function ballOnTerrain(x, y, z, r, body, ground, out) {
  const h = ground.height(x, z), v = body.velocity;
  // The nearest ground can be closer than what is straight below, by as much as the steepest slope allows.
  const reach = CONTACT_MARGIN + v.length() * LOOK_AHEAD;
  if (y - h > (r + reach) * Math.hypot(1, ground.maxSlope)) return;
  // Treat the ground as a plane, find the nearest point on it, then do it again from there.
  ground.normal(x, z, n1, h);
  const d = (y - h) * n1.y, fx = x - n1.x * d, fz = z - n1.z * d, fh = ground.height(fx, fz);
  ground.normal(fx, fz, n1, fh);
  const sep = (x - fx) * n1.x + (y - fh) * n1.y + (z - fz) * n1.z - r;
  // Fast bodies get their contact early, so they land on the surface rather than in it.
  if (sep > CONTACT_MARGIN + Math.max(0, -v.dot(n1)) * LOOK_AHEAD) return;
  const k = r + sep * 0.5;
  out.add(x - n1.x * k, y - n1.y * k, z - n1.z * k, -n1.x, -n1.y, -n1.z, sep);
}

// ---- Box against box: separating axis test, then face clipping ----

const halfA = [0, 0, 0];
const halfB = [0, 0, 0];
let polyIn = new Float64Array(48);
let polyOut = new Float64Array(48);
const candidates = Array.from({ length: 16 }, () => ({ x: 0, y: 0, z: 0, sep: 0 }));

function boxBox(a, b, out) {
  const A = a.axes, B = b.axes, ca = a.center, cb = b.center;
  halfA[0] = a.half.x; halfA[1] = a.half.y; halfA[2] = a.half.z;
  halfB[0] = b.half.x; halfB[1] = b.half.y; halfB[2] = b.half.z;
  const dx = cb.x - ca.x, dy = cb.y - ca.y, dz = cb.z - ca.z;

  const radius = (M, h, x, y, z) =>
    h[0] * Math.abs(M[0] * x + M[1] * y + M[2] * z) +
    h[1] * Math.abs(M[3] * x + M[4] * y + M[5] * z) +
    h[2] * Math.abs(M[6] * x + M[7] * y + M[8] * z);

  // Face axes. B must be clearly better than A, so the choice doesn't flip between steps.
  let best = -Infinity, bestAxis = -1;
  for (let i = 0; i < 6; i++) {
    const M = i < 3 ? A : B, k = (i % 3) * 3, x = M[k], y = M[k + 1], z = M[k + 2];
    const own = i < 3 ? halfA[i] + radius(B, halfB, x, y, z) : halfB[i - 3] + radius(A, halfA, x, y, z);
    const sep = Math.abs(dx * x + dy * y + dz * z) - own;
    if (sep > CONTACT_MARGIN) return;
    if (sep > best + (i === 3 ? 1e-3 : 1e-6)) { best = sep; bestAxis = i; }
  }

  // Edge pairs. Faces give steadier contact, so an edge has to win by a margin too.
  let edgeBest = -Infinity, ei = -1, ej = -1, ex = 0, ey = 0, ez = 0;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      const p = i * 3, q = j * 3;
      let x = A[p + 1] * B[q + 2] - A[p + 2] * B[q + 1];
      let y = A[p + 2] * B[q] - A[p] * B[q + 2];
      let z = A[p] * B[q + 1] - A[p + 1] * B[q];
      const l = Math.sqrt(x * x + y * y + z * z);
      if (l < 1e-3) continue;
      x /= l; y /= l; z /= l;
      const dist = dx * x + dy * y + dz * z;
      const sep = Math.abs(dist) - radius(A, halfA, x, y, z) - radius(B, halfB, x, y, z);
      if (sep > CONTACT_MARGIN) return;
      if (sep > edgeBest) {
        const s = dist < 0 ? -1 : 1;
        edgeBest = sep; ei = i; ej = j;
        ex = x * s; ey = y * s; ez = z * s;
      }
    }
  }
  if (ei >= 0 && edgeBest > best + 0.005 + 0.05 * Math.abs(best)) {
    edgeContact(A, B, ca, cb, ei, ej, ex, ey, ez, edgeBest, out);
    return;
  }

  if (bestAxis < 3) faceContact(A, halfA, ca, B, halfB, cb, bestAxis, dx, dy, dz, false, out);
  else faceContact(B, halfB, cb, A, halfA, ca, bestAxis - 3, -dx, -dy, -dz, true, out);
}

function edgeContact(A, B, ca, cb, i, j, nx, ny, nz, sep, out) {
  // The midpoints of the two edges that support the axis.
  let ax = ca.x, ay = ca.y, az = ca.z, bx = cb.x, by = cb.y, bz = cb.z;
  for (let k = 0; k < 3; k++) {
    const o = k * 3;
    if (k !== i) {
      const s = A[o] * nx + A[o + 1] * ny + A[o + 2] * nz > 0 ? halfA[k] : -halfA[k];
      ax += A[o] * s; ay += A[o + 1] * s; az += A[o + 2] * s;
    }
    if (k !== j) {
      const s = B[o] * nx + B[o + 1] * ny + B[o + 2] * nz > 0 ? -halfB[k] : halfB[k];
      bx += B[o] * s; by += B[o + 1] * s; bz += B[o + 2] * s;
    }
  }
  const p = i * 3, q = j * 3;
  const ux = A[p], uy = A[p + 1], uz = A[p + 2], vx = B[q], vy = B[q + 1], vz = B[q + 2];
  const wx = bx - ax, wy = by - ay, wz = bz - az;
  const uv = ux * vx + uy * vy + uz * vz, uw = ux * wx + uy * wy + uz * wz, vw = vx * wx + vy * wy + vz * wz;
  const s = Math.max(-halfA[i], Math.min(halfA[i], (uw - uv * vw) / (1 - uv * uv)));
  const x = ax + ux * s + nx * sep * 0.5, y = ay + uy * s + ny * sep * 0.5, z = az + uz * s + nz * sep * 0.5;
  out.add(x, y, z, nx, ny, nz, sep);
}

/** Clips the incident box's face against the sides of the reference box's face. */
function faceContact(R, hr, cr, I, hi, ci, axis, dx, dy, dz, flip, out) {
  const n = axis * 3;
  const s = dx * R[n] + dy * R[n + 1] + dz * R[n + 2] < 0 ? -1 : 1;
  const nx = R[n] * s, ny = R[n + 1] * s, nz = R[n + 2] * s;

  // The incident face is the one that looks back at the normal most directly.
  let inc = 0, incDot = 0;
  for (let k = 0; k < 3; k++) {
    const d = I[k * 3] * nx + I[k * 3 + 1] * ny + I[k * 3 + 2] * nz;
    if (Math.abs(d) > Math.abs(incDot)) { incDot = d; inc = k; }
  }
  const is = incDot > 0 ? -hi[inc] : hi[inc], u = ((inc + 1) % 3) * 3, v = ((inc + 2) % 3) * 3, m = inc * 3;
  const hu = hi[u / 3], hv = hi[v / 3];
  let count = 4;
  for (let k = 0; k < 4; k++) {
    const su = k === 0 || k === 3 ? -hu : hu, sv = k < 2 ? -hv : hv;
    for (let c = 0; c < 3; c++) {
      const base = c === 0 ? ci.x : c === 1 ? ci.y : ci.z;
      polyIn[k * 3 + c] = base + I[m + c] * is + I[u + c] * su + I[v + c] * sv;
    }
  }

  for (let side = 1; side <= 2 && count; side++) {
    const t = (axis + side) % 3, o = t * 3;
    for (let sign = -1; sign <= 1 && count; sign += 2) {
      const px = R[o] * sign, py = R[o + 1] * sign, pz = R[o + 2] * sign;
      count = clip(count, px, py, pz, px * cr.x + py * cr.y + pz * cr.z + hr[t]);
      [polyIn, polyOut] = [polyOut, polyIn];
    }
  }

  const d0 = nx * cr.x + ny * cr.y + nz * cr.z + hr[axis];
  let found = 0;
  for (let k = 0; k < count; k++) {
    const x = polyIn[k * 3], y = polyIn[k * 3 + 1], z = polyIn[k * 3 + 2];
    const sep = x * nx + y * ny + z * nz - d0;
    if (sep > CONTACT_MARGIN) continue;
    const p = candidates[found++];
    p.x = x - nx * sep * 0.5; p.y = y - ny * sep * 0.5; p.z = z - nz * sep * 0.5;
    p.sep = sep;
  }
  const f = flip ? -1 : 1;
  reduce(found, nx, ny, nz, (p) => out.add(p.x, p.y, p.z, nx * f, ny * f, nz * f, p.sep));
}

/** Keeps the part of the polygon where `dot(p, n) <= d` (Sutherland-Hodgman). */
function clip(count, nx, ny, nz, d) {
  let made = 0;
  for (let i = 0; i < count; i++) {
    const a = i * 3, b = ((i + 1) % count) * 3;
    const da = polyIn[a] * nx + polyIn[a + 1] * ny + polyIn[a + 2] * nz - d;
    const db = polyIn[b] * nx + polyIn[b + 1] * ny + polyIn[b + 2] * nz - d;
    if (da <= 0) {
      polyOut[made * 3] = polyIn[a]; polyOut[made * 3 + 1] = polyIn[a + 1]; polyOut[made * 3 + 2] = polyIn[a + 2];
      made++;
    }
    if (da * db < 0) {
      const t = da / (da - db);
      for (let c = 0; c < 3; c++) polyOut[made * 3 + c] = polyIn[a + c] + (polyIn[b + c] - polyIn[a + c]) * t;
      made++;
    }
  }
  return made;
}

/** Emits at most four candidates: the deepest, then the ones that span the largest area. */
function reduce(count, nx, ny, nz, emit) {
  if (count <= 4) {
    for (let i = 0; i < count; i++) emit(candidates[i]);
    return;
  }
  let a = 0;
  for (let i = 1; i < count; i++) if (candidates[i].sep < candidates[a].sep) a = i;
  const p = candidates[a];
  let b = -1, far = -1;
  for (let i = 0; i < count; i++) {
    const q = candidates[i], d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2 + (q.z - p.z) ** 2;
    if (i !== a && d > far) { far = d; b = i; }
  }
  const q = candidates[b], ux = q.x - p.x, uy = q.y - p.y, uz = q.z - p.z;
  let c = -1, d = -1, hi = 1e-9, lo = -1e-9;
  for (let i = 0; i < count; i++) {
    if (i === a || i === b) continue;
    const r = candidates[i], wx = r.x - p.x, wy = r.y - p.y, wz = r.z - p.z;
    const area = (uy * wz - uz * wy) * nx + (uz * wx - ux * wz) * ny + (ux * wy - uy * wx) * nz;
    if (area > hi) { hi = area; c = i; }
    if (area < lo) { lo = area; d = i; }
  }
  emit(p);
  emit(q);
  if (c >= 0) emit(candidates[c]);
  if (d >= 0) emit(candidates[d]);
}
