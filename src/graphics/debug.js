import { color } from '../math/util.js';
import { BOX, SPHERE, TERRAIN } from '../physics/shapes.js';

/** Collects lines for one frame. Handy for seeing colliders, rays and paths. */
export class DebugLines {
  constructor() {
    this.count = 0;
    this.data = new Float32Array(6 * 1024);
  }

  clear() { this.count = 0; }

  line(a, b, c = '#ffffff') {
    const [r, g, bl] = typeof c === 'string' ? color(c) : c;
    if ((this.count + 2) * 6 > this.data.length) {
      const bigger = new Float32Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    this.data.set([a.x, a.y, a.z, r, g, bl, b.x, b.y, b.z, r, g, bl], this.count * 6);
    this.count += 2;
  }

  /** Circle around `center`, spanned by two perpendicular unit axes. */
  circle(center, u, v, radius, c, from = 0, to = Math.PI * 2) {
    const n = 24, at = (i) => {
      const a = from + ((to - from) * i) / n, x = Math.cos(a) * radius, y = Math.sin(a) * radius;
      return { x: center.x + u.x * x + v.x * y, y: center.y + u.y * x + v.y * y, z: center.z + u.z * x + v.z * y };
    };
    for (let i = 0; i < n; i++) this.line(at(i), at(i + 1), c);
  }

  /** Outlines every collider: green awake, grey asleep, blue fixed, yellow trigger. */
  physics(world) {
    for (const body of world.bodies) {
      if (!body.enabled) continue;
      for (const s of body.shapes) {
        const c = color(s.isTrigger ? '#ffd23f' : !body.isDynamic ? '#4da3ff' : body.sleeping ? '#8a8f98' : '#4be08a');
        this.shape(s, c);
      }
    }
  }

  shape(s, c) {
    if (s.type === TERRAIN) return; // It has no edges to outline.
    const a = s.axes, o = s.center;
    const [x, y, z] = [0, 3, 6].map((k) => ({ x: a[k], y: a[k + 1], z: a[k + 2] }));
    const at = (i, j, k) => ({ x: o.x + x.x * i + y.x * j + z.x * k, y: o.y + x.y * i + y.y * j + z.y * k, z: o.z + x.z * i + y.z * j + z.z * k });
    if (s.type === BOX) {
      const { x: hx, y: hy, z: hz } = s.half;
      for (const [i, j] of [[-1, -1], [-1, 1], [1, -1], [1, 1]]) {
        this.line(at(-hx, i * hy, j * hz), at(hx, i * hy, j * hz), c);
        this.line(at(i * hx, -hy, j * hz), at(i * hx, hy, j * hz), c);
        this.line(at(i * hx, j * hy, -hz), at(i * hx, j * hy, hz), c);
      }
    } else if (s.type === SPHERE) {
      this.circle(o, x, y, s.radius, c);
      this.circle(o, y, z, s.radius, c);
      this.circle(o, z, x, s.radius, c);
    } else {
      const h = s.halfSegment, top = at(0, h, 0), bottom = at(0, -h, 0), r = s.radius;
      this.circle(top, x, z, r, c);
      this.circle(bottom, x, z, r, c);
      for (const side of [x, z]) {
        this.circle(top, side, y, r, c, 0, Math.PI);
        this.circle(bottom, side, y, r, c, Math.PI, Math.PI * 2);
      }
      for (const [i, k] of [[r, 0], [-r, 0], [0, r], [0, -r]]) this.line(at(i, h, k), at(i, -h, k), c);
    }
  }
}
