import { Component, Geometry, INSTANCE_FLOATS, InstancedMesh, MeshRenderer, Random, RigidBody, Shapes, Vec3 } from '../../src/index.js';
import * as looks from './looks.js';

/** Collision layers. Two shapes meet when each one's mask includes the other's layer. */
export const LAYER = { WORLD: 1, PLAYER: 2, ENEMY: 4, DEBRIS: 8, REMAINS: 16 };

// ---- The shape of the land: a pure function of the seed, so it never ends and never needs storing ----

const hash = (x, z, seed) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263) ^ Math.imul(seed, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
};

const GRADIENTS = Array.from({ length: 16 }, (_, i) => [Math.cos((i * Math.PI) / 8), Math.sin((i * Math.PI) / 8)]);

/** Smooth hills and hollows between about -1 and 1, one unit apart. */
function gradientNoise(x, z, seed) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const g00 = GRADIENTS[hash(ix, iz, seed) & 15], g10 = GRADIENTS[hash(ix + 1, iz, seed) & 15];
  const g01 = GRADIENTS[hash(ix, iz + 1, seed) & 15], g11 = GRADIENTS[hash(ix + 1, iz + 1, seed) & 15];
  const a = g00[0] * fx + g00[1] * fz, b = g10[0] * (fx - 1) + g10[1] * fz;
  const c = g01[0] * fx + g01[1] * (fz - 1), d = g11[0] * (fx - 1) + g11[1] * (fz - 1);
  return (a + (b - a) * u + (c - a + (a - b - c + d) * u) * v) * Math.SQRT2;
}

/** The whole field is one endless mountainside: it drops this much for every meter straight down it. */
export const TILT = 0.25;
/** The hills never rise or sink further than this from that slope. */
export const MAX_HILL = 40;
const MAX_SLOPE = 1.5;

// Hills and ramps are laid out in the mountain's own directions: `x` runs across it and `z` up it.

/** Long spurs and hollows, rolls, and small bumps. Too gentle to rise against the tilt for long, so a glide always goes on. */
const hills = (x, z) =>
  28 * gradientNoise(x / 200, z / 340, 1) + 8 * gradientNoise(x / 80 + 5.3, z / 100, 2) + 0.9 * gradientNoise(x / 29, z / 29 + 8.1, 3);

/** Room for one ramp each. It keeps clear of the borders, so a point only has to ask its own cell. */
const RAMP_CELL = { x: 46, z: 84 };

/** The ramp of a cell, or null: the middle and half the width, the lip, how long and how high it rises. */
function rampIn(ix, iz) {
  const h = hash(ix, iz, 41);
  if ((h & 15) < 4) return null;
  const part = (shift) => ((h >>> shift) & 63) / 63;
  return {
    middle: (ix + 0.24 + 0.52 * part(4)) * RAMP_CELL.x, half: 6 + 4 * part(10),
    lip: (iz + 0.12 + 0.5 * part(22)) * RAMP_CELL.z, rise: 13 + 5 * part(16), height: 1.5 + 0.7 * part(12),
  };
}

/** Height of the ramp at a point, if there is one: a slow rise, a sharp lip, and a short steep back. */
function ramps(x, z) {
  const ramp = rampIn(Math.floor(x / RAMP_CELL.x), Math.floor(z / RAMP_CELL.z));
  if (!ramp) return 0;
  const { half, rise, height } = ramp, across = Math.abs(x - ramp.middle), back = 5.5, along = z - ramp.lip;
  if (across >= half || along <= -back || along >= rise) return 0;
  const side = Math.min(1, (half - across) / 3), t = along > 0 ? 1 - along / rise : 1 + along / back;
  return height * side * side * (3 - 2 * side) * (along > 0 ? t * Math.sqrt(t) : t * t * (3 - 2 * t));
}

// Ponds lie in the cells that have no ramp.

/** Meters: the average radius of a pond, how deep it is, and how far around it the slope is leveled out. */
const POND = { radius: 7.5, depth: 0.45, bank: 9.5 };
/** What bends the shore: waves around it, `[how many, how high at most]`. Together they stay below a third of the radius. */
const SHORE = [[1, 0.09], [2, 0.12], [3, 0.08], [5, 0.04]];

/** Meters from the middle of a pond to its shore, in one direction. */
const shoreOf = (pond, angle) => pond.waves.reduce((sum, { n, size, turn }) => sum + size * Math.sin(n * angle + turn), 1) * POND.radius;

/** Meters from a point to the shore. Negative in the water. */
function beyondShore(pond, x, z) {
  const dx = x - pond.across, dz = z - pond.up, far = Math.hypot(dx, dz);
  return far > 25 ? far - POND.radius : far - shoreOf(pond, Math.atan2(dz, dx));
}

/** The ground in and around a pond: a shallow bowl, and a bank that leads back to the slope. */
function leveled(pond, x, z, land) {
  const beyond = beyondShore(pond, x, z);
  if (beyond >= POND.bank) return land;
  const far = Math.hypot(x - pond.across, z - pond.up), bed = pond.level + POND.depth * (Math.min((far / (far - beyond)) ** 2, 1.3) - 1);
  if (beyond <= 0.5) return bed;
  const t = (beyond - 0.5) / (POND.bank - 0.5);
  return bed + (land - bed) * t * t * (3 - 2 * t);
}

const cellKey = (ix, iz) => (ix + 32768) * 65536 + iz + 32768;

/**
 * The land of one game. The seed decides which way is down and where the hills and ramps are, and the same seed always
 * gives the same land. Every scene has its own as `scene.terrain`, so games with different ones can run side by side.
 */
export class Terrain {
  constructor(seed = 0) {
    const random = new Random(seed);
    this.seed = seed;
    /** The way down, as a yaw: whoever is turned this way looks straight down the mountain. */
    this.facing = random.range(0, Math.PI * 2);
    /** The same as a direction in x and z. */
    this.down = { x: -Math.sin(this.facing), z: -Math.cos(this.facing) };
    this._shift = { x: random.range(-4e5, 4e5), z: random.range(-4e5, 4e5) };
    /** Mixed into the places of trees, rocks and stalls, so that those are new as well. */
    this.salt = Math.floor(random.next() * 2 ** 32);
    /** Ponds and platforms by cell, once `furnish` was called. */
    this._ponds = this._pads = null;
  }

  /**
   * Adds ponds, and platforms in the sky behind the ramps. Agents train without them, on the land they have learned.
   * The surroundings of `start` stay dry.
   */
  furnish(start) {
    this._ponds = new Map();
    this._pads = new Map();
    this._dry = { across: this._across(start.x, start.z), up: this._up(start.x, start.z) };
    this._asked = NaN;
    this._answer = null;
  }

  _across(x, z) { return this.down.x * z - this.down.z * x + this._shift.x; }
  _up(x, z) { return this._shift.z - this.down.x * x - this.down.z * z; }
  /** The way back from there to x and z. */
  _place(across, up) {
    const a = across - this._shift.x, d = this._shift.z - up;
    return { x: d * this.down.x - a * this.down.z, z: d * this.down.z + a * this.down.x };
  }

  /** The even slope underneath the hills. */
  baseAt(x, z) { return -TILT * (this.down.x * x + this.down.z * z); }

  /** Ground level at a point. */
  heightAt(x, z) { return this._height(this._across(x, z), this._up(x, z)); }

  _height(a, u) {
    const land = TILT * (u - this._shift.z) + hills(a, u) + ramps(a, u);
    const pond = this._ponds && this._pondAt(a, u);
    return pond ? leveled(pond, a, u, land) : land;
  }

  _pondAt(a, u) { return this._pondIn(Math.floor(a / RAMP_CELL.x), Math.floor(u / RAMP_CELL.z)); }

  _pondIn(ix, iz) {
    const key = cellKey(ix, iz);
    // Whoever asks about one point mostly asks about its neighbors next.
    if (key === this._asked) return this._answer;
    let pond = this._ponds.get(key);
    if (pond === undefined) this._ponds.set(key, pond = this._makePond(ix, iz));
    this._asked = key;
    return (this._answer = pond);
  }

  _makePond(ix, iz) {
    if (rampIn(ix, iz)) return null;
    const random = new Random(hash(ix, iz, 61)), land = (a, u) => TILT * (u - this._shift.z) + hills(a, u);
    // The most level of a few places, and none at all where it is steep. The banks stay inside the cell.
    let best = null, least = 0.34;
    for (let i = 0; i < 12; i++) {
      const a = (ix + 0.5) * RAMP_CELL.x + random.range(-3, 3), u = (iz + 0.5) * RAMP_CELL.z + random.range(-20, 20);
      const slope = Math.hypot(land(a + 8, u) - land(a - 8, u), land(a, u + 8) - land(a, u - 8)) / 16;
      if (slope < least) { least = slope; best = { across: a, up: u }; }
    }
    if (!best || Math.hypot(best.across - this._dry.across, best.up - this._dry.up) < 45) return null;
    const waves = SHORE.map(([n, most]) => ({ n, size: most * random.range(0.5, 1), turn: random.range(0, Math.PI * 2) }));
    return { ...best, ...this._place(best.across, best.up), level: land(best.across, best.up), waves };
  }

  /** Meters to the shore of the pond around here. Negative in the water, Infinity where there is no pond. */
  shoreAt(x, z) {
    if (!this._ponds) return Infinity;
    const a = this._across(x, z), u = this._up(x, z), pond = this._pondAt(a, u);
    return pond ? beyondShore(pond, a, u) : Infinity;
  }

  /** The level of the water at a point, or -Infinity on dry land. */
  waterAt(x, z) { return this.shoreAt(x, z) < 0 ? this._pondAt(this._across(x, z), this._up(x, z)).level : -Infinity; }

  /** The ponds with their middle within `reach` meters: `{ x, z, level }` each. */
  pondsNear(x, z, reach) {
    const out = [], a = this._across(x, z), u = this._up(x, z);
    if (!this._ponds) return out;
    for (let ix = Math.floor((a - reach) / RAMP_CELL.x); ix <= (a + reach) / RAMP_CELL.x; ix++) {
      for (let iz = Math.floor((u - reach) / RAMP_CELL.z); iz <= (u + reach) / RAMP_CELL.z; iz++) {
        const pond = this._pondIn(ix, iz);
        if (pond && Math.hypot(pond.x - x, pond.z - z) <= reach) out.push(pond);
      }
    }
    return out;
  }

  /** Points along the shore, as x and z from the middle of the pond. Seen from above they run counterclockwise. */
  outline(pond, count) {
    const middle = this._place(pond.across, pond.up);
    return Array.from({ length: count }, (_, i) => {
      const angle = (-i / count) * Math.PI * 2, far = shoreOf(pond, angle);
      const { x, z } = this._place(pond.across + Math.cos(angle) * far, pond.up + Math.sin(angle) * far);
      return [x - middle.x, z - middle.z];
    });
  }

  /** The platforms within `reach` meters, seen from above: `{ x, y, z, n, next }`, with `n` from 1 to 3 and `y` at the top. */
  padsNear(x, z, reach) {
    const out = [], a = this._across(x, z), u = this._up(x, z);
    if (!this._pads) return out;
    // They lie up to 115 m below their ramp, and up to 17 m to its side.
    for (let ix = Math.floor((a - reach - 17) / RAMP_CELL.x); ix <= (a + reach + 17) / RAMP_CELL.x; ix++) {
      for (let iz = Math.floor((u - reach) / RAMP_CELL.z); iz <= (u + reach + 115) / RAMP_CELL.z; iz++) {
        const key = cellKey(ix, iz);
        let pads = this._pads.get(key);
        if (!pads) this._pads.set(key, pads = this._makePads(ix, iz));
        for (const pad of pads) if (Math.hypot(pad.x - x, pad.z - z) <= reach) out.push(pad);
      }
    }
    return out;
  }

  /** The first one is where a jump from the lip leads. The next two lie to one side or the other, farther and farther up. */
  _makePads(ix, iz) {
    const ramp = rampIn(ix, iz);
    if (!ramp) return [];
    const random = new Random(hash(ix, iz, 71)), { middle, lip } = ramp, top = this._height(middle, lip);
    const climb = Math.max(0, (top - this._height(middle, lip + 1.5)) / 1.5);
    const aside = (least, most) => random.range(least, most) * (random.next() < 0.5 ? -1 : 1);
    let a = middle + random.range(-1, 1), u = lip - 26, y = top + climb * 26 - 1.2;
    const pads = [];
    for (let i = 0; i < 3; i++) {
      if (i > 0) {
        const step = random.range(34, 42);
        a += i === 1 ? aside(3.5, 6.5) : aside(5, 9);
        u -= step;
        y -= step * 0.1;
      }
      y = Math.max(y, this._height(a, u) + 3.6 + i * 2);
      pads.push({ ...this._place(a, u), y, n: i + 1, next: null });
    }
    pads[0].next = pads[1];
    pads[1].next = pads[2];
    return pads;
  }

  rampAt(x, z) { return ramps(this._across(x, z), this._up(x, z)); }

  normalAt(x, z, out = new Vec3(), e = 0.5) {
    return out.set(this.heightAt(x - e, z) - this.heightAt(x + e, z), 2 * e, this.heightAt(x, z - e) - this.heightAt(x, z + e)).normalize();
  }

  /** A spur near the origin to start from, with a view down both of its sides. */
  findStart() {
    let best = null, top = -Infinity;
    for (let x = -160; x <= 160; x += 8) {
      for (let z = -160; z <= 160; z += 8) {
        const y = this.heightAt(x, z), h = y - this.baseAt(x, z);
        if (h > top && this.rampAt(x, z) === 0) { top = h; best = new Vec3(x, y, z); }
      }
    }
    return best;
  }
}

/** The one static body that everything stands on. */
export const createGround = (terrain) => new RigidBody({
  type: 'static',
  shape: Shapes.terrain((x, z) => terrain.heightAt(x, z), { maxSlope: MAX_SLOPE, friction: 0.8, layer: LAYER.WORLD }),
});

// ---- What you see of it ----

const CELLS = 16;
const LEAF = 32;
const ROOT = 1024;
const VIEW_DISTANCE = 1500;
const BUILDS_PER_FRAME = 3;

/** Two triangles per cell, then a strip hanging from each edge that hides cracks between levels of detail. */
const patchIndices = (() => {
  const n = CELLS + 1, out = [], at = (i, j) => j * n + i;
  for (let j = 0; j < CELLS; j++) {
    for (let i = 0; i < CELLS; i++) out.push(at(i, j), at(i, j + 1), at(i + 1, j), at(i + 1, j), at(i, j + 1), at(i + 1, j + 1));
  }
  const edges = [
    (i) => at(CELLS - i, 0), (i) => at(i, CELLS), (i) => at(0, i), (i) => at(CELLS, CELLS - i),
  ];
  edges.forEach((edge, e) => {
    for (let i = 0; i < CELLS; i++) {
      const a = edge(i), b = edge(i + 1), low = n * n + e * n + i;
      out.push(a, low, b, b, low, low + 1);
    }
  });
  return new Uint16Array(out);
})();

function buildPatch(terrain, x0, z0, size) {
  const n = CELLS + 1, step = size / CELLS, half = size / 2, drop = 1 + size * 0.04, normal = new Vec3();
  const positions = new Float32Array((n * n + 4 * n) * 3), normals = new Float32Array(positions.length);
  let o = 0;
  const put = (i, j, lower) => {
    const x = x0 + i * step, z = z0 + j * step;
    terrain.normalAt(x, z, normal, 0.75);
    positions[o] = x - x0 - half; positions[o + 1] = terrain.heightAt(x, z) - lower; positions[o + 2] = z - z0 - half;
    normals[o] = normal.x; normals[o + 1] = normal.y; normals[o + 2] = normal.z;
    o += 3;
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) put(i, j, 0);
  for (let i = 0; i < n; i++) put(CELLS - i, 0, drop);
  for (let i = 0; i < n; i++) put(i, CELLS, drop);
  for (let i = 0; i < n; i++) put(0, i, drop);
  for (let i = 0; i < n; i++) put(CELLS, CELLS - i, drop);
  return new Geometry({ positions, normals, indices: patchIndices });
}

/**
 * Draws the ground around `focus` as square patches that get larger with distance.
 * New patches are built a few per frame, and swapped in together once a whole set is ready.
 */
export class Land extends Component {
  focus = null;

  onAttach() {
    this.patches = new Map();
    this._wanted = null;
    this._center = new Vec3(Infinity, 0, 0);
    this._plan();
    while (this._queue.length) this._build(this._queue.pop());
    this._swap();
  }

  onDetach() { for (const p of this.patches.values()) this.engine?.renderer.release(p.geometry); }

  onUpdate() {
    if (!this._wanted) {
      const p = this.focus.position;
      if (Math.hypot(p.x - this._center.x, p.z - this._center.z) < 8) return;
      this._plan();
    }
    for (let i = 0; i < BUILDS_PER_FRAME && this._queue.length; i++) this._build(this._queue.pop());
    if (!this._queue.length) this._swap();
  }

  _plan() {
    const { x: px, z: pz } = this.focus.position, wanted = new Map();
    this._center.set(px, 0, pz);
    const visit = (x, z, size) => {
      const d = Math.hypot(Math.max(x - px, 0, px - x - size), Math.max(z - pz, 0, pz - z - size));
      if (d > VIEW_DISTANCE) return;
      if (size > LEAF && d < size * 1.3) {
        const h = size / 2;
        visit(x, z, h); visit(x + h, z, h); visit(x, z + h, h); visit(x + h, z + h, h);
      } else {
        wanted.set(`${size}:${x}:${z}`, { x, z, size, d });
      }
    };
    const reach = Math.ceil(VIEW_DISTANCE / ROOT), cx = Math.floor(px / ROOT), cz = Math.floor(pz / ROOT);
    for (let i = -reach; i <= reach; i++) for (let j = -reach; j <= reach; j++) visit((cx + i) * ROOT, (cz + j) * ROOT, ROOT);
    this._wanted = wanted;
    // Nearest last, because the queue is taken from the end.
    this._queue = [...wanted].filter(([key]) => !this.patches.has(key)).sort((a, b) => b[1].d - a[1].d);
  }

  _build([key, { x, z, size }]) {
    const geometry = buildPatch(this.scene.terrain, x, z, size);
    const entity = this.scene.create({
      parent: this.entity, position: [x + size / 2, 0, z + size / 2],
      // The slopes already look dark on their far side; drawing them into the shadow maps as well isn't worth the time.
      components: [new MeshRenderer({ geometry, material: looks.ground, castShadow: false })],
    });
    entity.active = false;
    this.patches.set(key, { entity, geometry });
  }

  _swap() {
    for (const [key, { entity, geometry }] of this.patches) {
      if (this._wanted.has(key)) { entity.active = true; continue; }
      entity.destroy();
      this.engine?.renderer.release(geometry);
      this.patches.delete(key);
    }
    this._wanted = null;
  }
}

/**
 * A square of instanced clumps that follows `focus`. Each cell of the world always gets the same clump, and only the
 * cells that come into range are filled in again, so moving costs next to nothing.
 */
class Carpet extends Component {
  focus = null;
  cell = 2;
  span = 64;
  /** Writes one instance for a world cell: `fill(ix, iz, x, z, data, offset)`. */
  fill = null;
  /** `{ geometry, material, near, far }` for each level of detail. */
  levels = [];

  onAttach() {
    const count = this.span * this.span;
    this._data = new Float32Array(count * INSTANCE_FLOATS);
    this._cells = new Float64Array(count * 2).fill(NaN);
    for (const level of this.levels) this.entity.add(new InstancedMesh({ ...level, data: this._data, count }));
    this._last = null;
    this.onUpdate();
  }

  onUpdate() {
    const { cell, span } = this, p = this.focus.position;
    const cx = Math.floor(p.x / cell), cz = Math.floor(p.z / cell);
    if (this._last && this._last[0] === cx && this._last[1] === cz) return;
    this._last = [cx, cz];
    const mod = (v) => ((v % span) + span) % span;
    for (let iz = cz - span / 2; iz < cz + span / 2; iz++) {
      for (let ix = cx - span / 2; ix < cx + span / 2; ix++) {
        const slot = mod(iz) * span + mod(ix);
        if (this._cells[slot * 2] === ix && this._cells[slot * 2 + 1] === iz) continue;
        this._cells[slot * 2] = ix;
        this._cells[slot * 2 + 1] = iz;
        this.fill(ix, iz, (ix + 0.5) * cell, (iz + 0.5) * cell, this._data, slot * INSTANCE_FLOATS);
      }
    }
  }
}

/** Lays a clump flat on the slope: the matrix leans the ground plane but keeps "up" vertical. */
function layOnSlope(terrain, data, o, x, z, turn, reach, scale, tint) {
  const gx = (terrain.heightAt(x + reach, z) - terrain.heightAt(x - reach, z)) / (2 * reach);
  const gz = (terrain.heightAt(x, z + reach) - terrain.heightAt(x, z - reach)) / (2 * reach);
  const c = Math.cos(turn) * scale, s = Math.sin(turn) * scale;
  data[o] = c; data[o + 1] = gx * c - gz * s; data[o + 2] = -s; data[o + 3] = 0;
  data[o + 4] = 0; data[o + 5] = scale; data[o + 6] = 0; data[o + 7] = 0;
  data[o + 8] = s; data[o + 9] = gx * s + gz * c; data[o + 10] = c; data[o + 11] = 0;
  data[o + 12] = x; data[o + 13] = terrain.heightAt(x, z); data[o + 14] = z; data[o + 15] = 1;
  data[o + 16] = tint[0]; data[o + 17] = tint[1]; data[o + 18] = tint[2]; data[o + 19] = 1;
}

const PLAIN = [1, 1, 1];

export const createGrass = (focus, terrain) => new Carpet({
  focus,
  cell: looks.GRASS_CELL,
  span: 64,
  levels: looks.grassLevels,
  // Quarter turns keep neighboring clumps from looking alike and still tile without gaps.
  fill(ix, iz, x, z, data, o) {
    layOnSlope(terrain, data, o, x, z, (hash(ix, iz, 11) & 3) * (Math.PI / 2), looks.GRASS_CELL / 2, 1, PLAIN);
    // Only the shallows of a pond have some.
    if (terrain.shoreAt(x, z) < -0.7) data[o + 13] -= 1e5;
  },
});

export const createFlowers = (focus, terrain) => new Carpet({
  focus,
  cell: 5,
  span: 24,
  levels: looks.flowerLevels,
  fill(ix, iz, x, z, data, o) {
    const h = hash(ix, iz, 21), drift = gradientNoise(x / 38, z / 38, 22);
    const kind = looks.flowerColors[Math.floor((gradientNoise(x / 90, z / 90, 23) * 0.5 + 0.5) * looks.flowerColors.length * 0.999)];
    const shown = drift > 0.12 && (h & 3) !== 0 && terrain.shoreAt(x, z) > 2.5;
    layOnSlope(terrain, data, o, x, z, ((h >>> 4) & 63) / 10, 1.5, 0.8 + ((h >>> 10) & 15) / 40, kind ?? PLAIN);
    if (!shown) data[o + 13] -= 1e5; // Far below the ground, where it is never in view.
  },
});

/** The solid part of a treetop, for a tree of size 1. */
const CROWN = { radius: 1.5, height: 4.6 };

/** Rocks and lone trees: solid, in places that depend only on the terrain's seed, present within a few hundred meters. */
export class Landmarks extends Component {
  focus = null;
  /** Kept clear, so nobody starts inside a rock. */
  start = null;
  /** The stalls, which need some room as well. */
  kiosks = null;
  /** Other places to keep clear, `{ position }` each. */
  keep = [];
  /** Whether there are more of them than agents have learned to ride around. */
  dense = false;
  cell = 64;
  reach = 8;

  onAttach() {
    this._cells = new Map();
    this.onUpdate();
  }

  onUpdate() {
    const p = this.focus.position, cx = Math.floor(p.x / this.cell), cz = Math.floor(p.z / this.cell);
    if (this._at === `${cx}:${cz}`) return;
    this._at = `${cx}:${cz}`;
    for (const [key, c] of this._cells) {
      if (Math.hypot(c.ix - cx, c.iz - cz) <= this.reach + 1) continue;
      for (const e of c.entities) e.destroy();
      this._cells.delete(key);
    }
    for (let ix = cx - this.reach; ix <= cx + this.reach; ix++) {
      for (let iz = cz - this.reach; iz <= cz + this.reach; iz++) {
        const key = `${ix}:${iz}`;
        if (Math.hypot(ix - cx, iz - cz) <= this.reach && !this._cells.has(key)) this._cells.set(key, { ix, iz, entities: this._fill(ix, iz) });
      }
    }
  }

  /** Calls `visit(x, z, radius)` for everything solid in the cells around a point. */
  solids(x, z, visit) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        for (const e of this._cells.get(`${ix}:${iz}`)?.entities ?? []) visit(e.position.x, e.position.z, e.scale.x * (e.name === 'Tree' ? 0.24 : 0.5));
      }
    }
  }

  /**
   * Calls `visit(x, z, radius, bottom, top)` for everything around a point that a rider could run into. A tree is a trunk and
   * a crown.
   */
  obstacles(x, z, visit) {
    const cx = Math.floor(x / this.cell), cz = Math.floor(z / this.cell);
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        for (const e of this._cells.get(`${ix}:${iz}`)?.entities ?? []) {
          const p = e.position, size = e.scale.x;
          if (e.name === 'Tree') {
            visit(p.x, p.z, 0.26 * size, p.y - 1, p.y + 3.6 * size);
            visit(p.x, p.z, CROWN.radius * size, p.y + (CROWN.height - CROWN.radius) * size, p.y + (CROWN.height + CROWN.radius) * size);
          } else visit(p.x, p.z, 0.5 * size, p.y - 1, p.y + 0.35 * size);
        }
      }
    }
  }

  _fill(ix, iz) {
    const { terrain } = this.scene, { down } = terrain, random = new Random(hash(ix, iz, 31) ^ terrain.salt), out = [];
    const spot = (r = random) => [(ix + r.next()) * this.cell, (iz + r.next()) * this.cell];
    // Ramps stay clear too, and so does the ground just below them, where people come down. The stalls take longest to ask.
    const clear = (x, z) => Math.hypot(x - this.start.x, z - this.start.z) > 14 &&
      !this.keep.some(({ position: p }) => Math.hypot(x - p.x, z - p.z) < 6) &&
      [0, 12, 24].every((d) => terrain.rampAt(x - down.x * d, z - down.z * d) === 0) &&
      terrain.shoreAt(x, z) > 1.5 && !(this.kiosks?.nearest({ x, z }).distance < 7);
    const clearAbove = (x, z) => !terrain.padsNear(x, z, 8).length && clear(x, z);
    const rocks = random.next() < 0.45 ? random.int(1, 3) : 0;
    const [rx, rz] = spot();
    for (let i = 0; i < rocks; i++) {
      const size = random.range(0.7, i ? 1.5 : 2.8), x = rx + random.range(-4, 4) * i, z = rz + random.range(-4, 4) * i;
      if (clear(x, z)) out.push(this._rock(x, z, size, random));
    }
    if (random.next() < 0.3) {
      const [x, z] = spot();
      if (clearAbove(x, z)) out.push(this._tree(x, z, random.range(0.85, 1.35), random));
    }
    if (!this.dense) return out;
    // From random numbers of their own, so that the ones above stay where they are.
    const more = new Random(hash(ix, iz, 51) ^ terrain.salt);
    for (let n = more.int(0, 2); n > 0; n--) {
      const [x, z] = spot(more);
      if (clearAbove(x, z)) out.push(this._tree(x, z, more.range(0.85, 1.5), more));
    }
    for (let n = more.int(0, 3); n > 0; n--) {
      const [x, z] = spot(more);
      if (clear(x, z)) out.push(this._rock(x, z, more.range(0.9, 3), more));
    }
    return out;
  }

  _rock(x, z, size, random) {
    return this.scene.create({
      name: 'Rock', parent: this.entity, position: [x, this.scene.terrain.heightAt(x, z) + size * 0.1, z],
      rotation: [random.range(-14, 14), random.range(0, 360), random.range(-14, 14)], scale: size,
      components: [
        new MeshRenderer({ geometry: random.pick(looks.rockShapes), material: looks.rock }),
        new RigidBody({ type: 'static', shape: Shapes.sphere(size * 0.5, { layer: LAYER.WORLD }) }),
      ],
    });
  }

  _tree(x, z, size, random) {
    const tree = this.scene.create({
      name: 'Tree', parent: this.entity, position: [x, this.scene.terrain.heightAt(x, z), z], rotation: [0, random.range(0, 360), 0], scale: size,
      components: [
        new MeshRenderer({ geometry: looks.trunkShape, material: looks.bark }),
        new RigidBody({
          type: 'static',
          shapes: [
            Shapes.capsule(0.24 * size, 4 * size, { offset: [0, 1.6 * size, 0], layer: LAYER.WORLD }),
            ...(this.dense ? [Shapes.sphere(CROWN.radius * size, { offset: [0, CROWN.height * size, 0], layer: LAYER.WORLD })] : []),
          ],
        }),
      ],
    });
    this.scene.create({ parent: tree, components: [new MeshRenderer({ geometry: random.pick(looks.crownShapes), material: looks.leaves })] });
    return tree;
  }
}
