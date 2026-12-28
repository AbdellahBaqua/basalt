import { Component, Geometry, MeshRenderer, clamp } from '../../src/index.js';
import * as looks from './looks.js';

const POINTS = 44;
/** Rings around the middle, as parts of the way to the shore. The last one ends under the bank. */
const RINGS = [0.4, 0.75, 0.92, 1.08];

/** The surface of a pond, in the shape of its shore. The first texture coordinate is 0 in the middle and 1 at the shore. */
function surfaceOf(terrain, pond) {
  const shore = terrain.outline(pond, POINTS), positions = [0, 0, 0], uvs = [0, 0], indices = [];
  RINGS.forEach((part, r) => shore.forEach(([x, z], i) => {
    positions.push(x * part, 0, z * part);
    uvs.push(part, 0);
    const a = 1 + r * POINTS + i, b = 1 + r * POINTS + ((i + 1) % POINTS);
    if (r === 0) indices.push(0, a, b);
    else indices.push(a - POINTS, a, b, a - POINTS, b, b - POINTS);
  }));
  const normals = positions.map((_, i) => (i % 3 === 1 ? 1 : 0));
  return new Geometry({ positions, normals, uvs, indices });
}

/** Draws the ponds around `focus`. Their beds are part of the terrain. */
export class Water extends Component {
  focus = null;
  reach = 380;

  _shown = new Map();
  _at = { x: Infinity, z: 0 };

  onAttach() { this.onUpdate(); }

  onUpdate() {
    const { x, z } = this.focus.position, { terrain } = this.scene;
    if (!(Math.hypot(x - this._at.x, z - this._at.z) < 24)) {
      this._at = { x, z };
      for (const [pond, shown] of this._shown) if (Math.hypot(pond.x - x, pond.z - z) > this.reach + 30) this._remove(pond, shown);
      for (const pond of terrain.pondsNear(x, z, this.reach)) {
        if (this._shown.has(pond)) continue;
        const geometry = surfaceOf(terrain, pond);
        this._shown.set(pond, {
          geometry,
          entity: this.scene.create({ parent: this.entity, position: [pond.x, pond.level, pond.z], components: [new MeshRenderer({ geometry, material: looks.water, castShadow: false })] }),
        });
      }
    }
    // Far away the ground is drawn with fewer points and would cover the water, so it is lifted a little there.
    for (const [pond, { entity }] of this._shown) entity.position.y = pond.level + clamp((Math.hypot(pond.x - x, pond.z - z) - 80) * 0.006, 0, 1.8);
  }

  _remove(pond, { entity, geometry }) {
    entity.destroy();
    this.engine?.renderer.release(geometry);
    this._shown.delete(pond);
  }

  onDetach() { for (const { geometry } of this._shown.values()) this.engine?.renderer.release(geometry); }
}
