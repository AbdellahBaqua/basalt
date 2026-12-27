import { BOX, SPHERE, TERRAIN } from './shapes.js';
import { Vec3 } from '../math/vec3.js';

const MAX_TERRAIN_RAY = 4000;
const n = new Vec3();

/**
 * Ray against one shape. The direction must be unit length. Rays that start inside a shape
 * don't hit it. Returns `{ distance, nx, ny, nz }` or null.
 */
export function raycastShape(s, ox, oy, oz, dx, dy, dz, max) {
  if (s.type === BOX) return rayBox(s, ox, oy, oz, dx, dy, dz, max);
  if (s.type === TERRAIN) return rayTerrain(s, ox, oy, oz, dx, dy, dz, max);
  const c = s.center;
  if (s.type === SPHERE) return raySphere(c.x, c.y, c.z, s.radius, ox, oy, oz, dx, dy, dz, max);
  return rayCapsule(s, ox, oy, oz, dx, dy, dz, max);
}

function rayBox(s, ox, oy, oz, dx, dy, dz, max) {
  const R = s.axes, c = s.center, h = [s.half.x, s.half.y, s.half.z];
  const px = ox - c.x, py = oy - c.y, pz = oz - c.z;
  let near = -Infinity, far = max, axis = -1, sign = 0;
  for (let i = 0; i < 3; i++) {
    const k = i * 3;
    const o = px * R[k] + py * R[k + 1] + pz * R[k + 2], d = dx * R[k] + dy * R[k + 1] + dz * R[k + 2];
    if (Math.abs(d) < 1e-12) {
      if (Math.abs(o) > h[i]) return null;
      continue;
    }
    let t1 = (-h[i] - o) / d, t2 = (h[i] - o) / d, sg = -1;
    if (t1 > t2) { [t1, t2] = [t2, t1]; sg = 1; }
    if (t1 > near) { near = t1; axis = k; sign = sg; }
    if (t2 < far) far = t2;
    if (near > far) return null;
  }
  if (near < 0 || axis < 0) return null;
  return { distance: near, nx: R[axis] * sign, ny: R[axis + 1] * sign, nz: R[axis + 2] * sign };
}

function raySphere(cx, cy, cz, r, ox, oy, oz, dx, dy, dz, max) {
  const mx = ox - cx, my = oy - cy, mz = oz - cz;
  const b = mx * dx + my * dy + mz * dz, c = mx * mx + my * my + mz * mz - r * r;
  if (c < 0 || b > 0) return null;
  const disc = b * b - c;
  if (disc < 0) return null;
  const t = -b - Math.sqrt(disc);
  if (t < 0 || t > max) return null;
  return { distance: t, nx: (mx + dx * t) / r, ny: (my + dy * t) / r, nz: (mz + dz * t) / r };
}

function rayCapsule(s, ox, oy, oz, dx, dy, dz, max) {
  const c = s.center, ux = s.axes[3], uy = s.axes[4], uz = s.axes[5], h = s.halfSegment, r = s.radius;
  const mx = ox - c.x, my = oy - c.y, mz = oz - c.z;
  const mu = mx * ux + my * uy + mz * uz, du = dx * ux + dy * uy + dz * uz;
  const along = Math.max(-h, Math.min(h, mu));
  if ((mx - ux * along) ** 2 + (my - uy * along) ** 2 + (mz - uz * along) ** 2 < r * r) return null;

  // The curved side first: an infinite cylinder, accepted only between the caps.
  const a = 1 - du * du;
  if (a > 1e-9) {
    const b = mx * dx + my * dy + mz * dz - mu * du, k = mx * mx + my * my + mz * mz - mu * mu - r * r;
    const disc = b * b - a * k;
    if (disc >= 0) {
      const t = (-b - Math.sqrt(disc)) / a, y = mu + t * du;
      if (t >= 0 && t <= max && Math.abs(y) <= h) {
        return { distance: t, nx: (mx + dx * t - ux * y) / r, ny: (my + dy * t - uy * y) / r, nz: (mz + dz * t - uz * y) / r };
      }
    }
  }
  const lo = raySphere(c.x - ux * h, c.y - uy * h, c.z - uz * h, r, ox, oy, oz, dx, dy, dz, max);
  const hi = raySphere(c.x + ux * h, c.y + uy * h, c.z + uz * h, r, ox, oy, oz, dx, dy, dz, max);
  if (!lo || !hi) return lo ?? hi;
  return lo.distance < hi.distance ? lo : hi;
}

function rayTerrain(s, ox, oy, oz, dx, dy, dz, max) {
  let gap = oy - s.height(ox, oz), t = 0, before = 0;
  if (gap < 0) return null;
  max = Math.min(max, MAX_TERRAIN_RAY);
  // The gap can't close faster than this, so stepping by gap / closing never jumps over a hill.
  const closing = Math.max(0.05, s.maxSlope * Math.hypot(dx, dz) - dy);
  while (gap > 0) {
    if (t >= max || (dy >= 0 && oy + dy * t > s.maxHeight)) return null;
    before = t;
    t = Math.min(max, t + Math.max(0.05, gap / closing));
    gap = oy + dy * t - s.height(ox + dx * t, oz + dz * t);
  }
  for (let i = 0; i < 12; i++) {
    const mid = (before + t) / 2;
    if (oy + dy * mid > s.height(ox + dx * mid, oz + dz * mid)) before = mid;
    else t = mid;
  }
  s.normal(ox + dx * t, oz + dz * t, n);
  return { distance: t, nx: n.x, ny: n.y, nz: n.z };
}

export function sphereTouchesShape(s, p, radius) {
  if (s.type === TERRAIN) {
    const h = s.height(p.x, p.z);
    return (p.y - h) * s.normal(p.x, p.z, n, h).y <= radius;
  }
  const dx = p.x - s.center.x, dy = p.y - s.center.y, dz = p.z - s.center.z, R = s.axes;
  if (s.type === BOX) {
    const ex = Math.max(0, Math.abs(dx * R[0] + dy * R[1] + dz * R[2]) - s.half.x);
    const ey = Math.max(0, Math.abs(dx * R[3] + dy * R[4] + dz * R[5]) - s.half.y);
    const ez = Math.max(0, Math.abs(dx * R[6] + dy * R[7] + dz * R[8]) - s.half.z);
    return ex * ex + ey * ey + ez * ez <= radius * radius;
  }
  const h = s.halfSegment ?? 0, t = Math.max(-h, Math.min(h, dx * R[3] + dy * R[4] + dz * R[5]));
  const x = dx - R[3] * t, y = dy - R[4] * t, z = dz - R[5] * t;
  return x * x + y * y + z * z <= (radius + s.radius) ** 2;
}
