import { Component, Random, RigidBody, Shapes } from '../../src/index.js';
import * as looks from './looks.js';
import { LAYER } from './land.js';
import { dress } from './effects.js';

/**
 * What the shops sell. The brands are made up, and differ only in how they look and burn.
 * `thick` is how heavy the smoke is, `width` and `length` compare with a plain cigarette, `burn` is how fast it goes.
 */
export const BRANDS = [
  { id: 'haystack', name: 'Haystack', price: 0, note: 'White paper and a cork tip. Everybody starts here.', paper: '#efe9dc', tip: '#c98f4e', smoke: '#c9ccd0', thick: 1, width: 1, length: 1, burn: 1 },
  { id: 'crow', name: 'Black Crow', price: 15, note: 'Black paper, gold tip, heavy smoke.', paper: '#1b1a1f', tip: '#d0a53c', smoke: '#e4e2df', thick: 2, width: 1.05, length: 1.05, burn: 1 },
  { id: 'heron', name: 'Blue Heron Slims', price: 30, note: 'Long and thin, with a pale blue haze.', paper: '#eef3f6', tip: '#4f7ea6', smoke: '#9dbde0', thick: 0.9, width: 0.72, length: 1.35, burn: 1 },
  { id: 'rye', name: 'Rye & Ember', price: 45, note: 'A brown cigarillo with no filter. Burns at half the pace.', paper: '#5b3418', tip: null, smoke: '#d6c8b4', thick: 1.6, width: 1.5, length: 1.45, burn: 0.5 },
  { id: 'marigold', name: 'Marigold', price: 70, note: 'Yellow paper, and smoke the color of roses.', paper: '#e3ab2b', tip: '#b4412c', smoke: '#e88fa4', thick: 1.7, width: 1.1, length: 1.1, burn: 0.85 },
];

/** The player's coins, the brands they own, and the one in their pocket. `store` keeps it between visits. */
export class Purse {
  constructor(store = null) {
    this.store = store;
    let saved = null;
    try { saved = JSON.parse(store?.get('purse') ?? 'null'); } catch { /* Damaged: start afresh. */ }
    this.coins = Number.isFinite(saved?.coins) ? Math.max(0, Math.floor(saved.coins)) : 0;
    this.owned = new Set(BRANDS.filter((b) => b.price === 0 || (Array.isArray(saved?.owned) && saved.owned.includes(b.id))).map((b) => b.id));
    this.brand = BRANDS.find((b) => b.id === saved?.brand && this.owned.has(b.id)) ?? BRANDS[0];
  }

  earn(coins) { this.coins += coins; this._save(); }

  /** Picks a brand, paying for it if it isn't owned yet. Returns false when the coins don't stretch. */
  choose(id) {
    const brand = BRANDS.find((b) => b.id === id);
    if (!brand) return false;
    if (!this.owned.has(id)) {
      if (this.coins < brand.price) return false;
      this.coins -= brand.price;
      this.owned.add(id);
    }
    this.brand = brand;
    this._save();
    return true;
  }

  _save() { this.store?.set('purse', JSON.stringify({ coins: this.coins, owned: [...this.owned], brand: this.brand.id })); }
}

const CELL = 260;
const SIZE = { width: 2.8, depth: 1.8 };

/** Roadside stalls: one by the start, and one in every square of the field, in places that depend only on the terrain's seed. */
export class Kiosks extends Component {
  focus = null;
  /** `{ x, z, yaw }` of the one near the start. */
  first = null;
  /** How many squares away stalls are built. */
  reach = 2;

  onAttach() {
    this._cells = new Map();
    this.onUpdate();
  }

  _spot(ix, iz) {
    if (ix === Math.floor(this.first.x / CELL) && iz === Math.floor(this.first.z / CELL)) return this.first;
    const { terrain } = this.scene, random = new Random((Math.imul(ix, 73856093) ^ Math.imul(iz, 19349663) ^ 77 ^ terrain.salt) >>> 0);
    let best = null, level = -1;
    // The most level of a few places, away from the borders of the square.
    for (let i = 0; i < 12; i++) {
      const x = (ix + random.range(0.15, 0.85)) * CELL, z = (iz + random.range(0.15, 0.85)) * CELL, y = terrain.normalAt(x, z).y;
      if (y > level && terrain.rampAt(x, z) === 0 && terrain.shoreAt(x, z) > 6) { level = y; best = { x, z }; }
    }
    return { ...best, yaw: random.range(0, Math.PI * 2) };
  }

  /** The closest stall to a place, and how far it is. */
  nearest(p) {
    const cx = Math.floor(p.x / CELL), cz = Math.floor(p.z / CELL);
    let out = null, distance = Infinity;
    for (let ix = cx - 1; ix <= cx + 1; ix++) {
      for (let iz = cz - 1; iz <= cz + 1; iz++) {
        const spot = this._cells.get(`${ix}:${iz}`)?.spot ?? this._spot(ix, iz), d = Math.hypot(spot.x - p.x, spot.z - p.z);
        if (d < distance) { distance = d; out = spot; }
      }
    }
    return { spot: out, distance };
  }

  /** Calls `visit(x, z, radius)` for every stall that is built. */
  solids(visit) { for (const { spot } of this._cells.values()) visit(spot.x, spot.z, SIZE.width * 0.6); }

  onUpdate() {
    const p = this.focus.position, cx = Math.floor(p.x / CELL), cz = Math.floor(p.z / CELL);
    if (this._at === `${cx}:${cz}`) return;
    this._at = `${cx}:${cz}`;
    for (const [key, c] of this._cells) {
      if (Math.max(Math.abs(c.ix - cx), Math.abs(c.iz - cz)) <= this.reach) continue;
      c.entity.destroy();
      this._cells.delete(key);
    }
    for (let ix = cx - this.reach; ix <= cx + this.reach; ix++) {
      for (let iz = cz - this.reach; iz <= cz + this.reach; iz++) {
        const key = `${ix}:${iz}`;
        if (this._cells.has(key)) continue;
        const spot = this._spot(ix, iz);
        this._cells.set(key, { ix, iz, spot, entity: this._build(spot) });
      }
    }
  }

  _build({ x, z, yaw }) {
    // The floor sits at the highest corner; the plinth reaches down past the lowest.
    const c = Math.cos(yaw), s = Math.sin(yaw), w = SIZE.width / 2, d = SIZE.depth / 2;
    const y = Math.max(...[[-w, -d], [w, -d], [-w, d], [w, d], [0, 0]].map(([a, b]) => this.scene.terrain.heightAt(x + a * c + b * s, z - a * s + b * c)));
    const solid = { layer: LAYER.WORLD, mask: 0xffff };
    const stall = this.scene.create({
      name: 'Kiosk', parent: this.entity, position: [x, y, z], rotation: [0, (yaw * 180) / Math.PI, 0],
      components: [new RigidBody({
        type: 'static',
        shapes: [
          Shapes.box([SIZE.width, 3.2, SIZE.depth], { offset: [0, -0.5, 0], ...solid }),
          Shapes.box([SIZE.width, 2.6, 0.12], { offset: [0, 1.3, -d + 0.06], ...solid }),
          Shapes.box([SIZE.width + 0.5, 0.12, SIZE.depth + 0.9], { offset: [0, 2.55, 0.2], ...solid }),
        ],
      })],
    });
    return dress(stall, looks.kiosk);
  }
}
