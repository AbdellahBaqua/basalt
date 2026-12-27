import { Component, Geometry, Material, MeshRenderer, Random, Vec3 } from '../../src/index.js';
import { WIND } from './looks.js';

const DROPS = 2600;
/** The drops fill a box around the camera. Whatever leaves it on one side comes back in on the other. */
const BOX = [22, 13, 22];
const FALL = new Vec3(WIND[0] * 2.4, -9.5, WIND[1] * 2.4);
/** How long the eye smears a drop, in seconds. */
const SMEAR = 0.026;

/** Every drop is one thin quad: where it starts in the box, a number of its own, and which corner this is. */
const dropShape = (() => {
  const random = new Random(5), positions = [], normals = [], uvs = [], indices = [];
  for (let i = 0; i < DROPS; i++) {
    const at = BOX.map((size) => random.range(-0.5, 0.5) * size), k = i / DROPS, base = i * 4;
    for (const end of [0, 1]) {
      for (const side of [-1, 1]) {
        positions.push(...at);
        normals.push(side, 0, 0);
        uvs.push(k, end);
      }
    }
    indices.push(base, base + 1, base + 2, base + 2, base + 1, base + 3);
  }
  return new Geometry({ positions, normals, uvs, indices });
})();

const box = `vec3(${BOX.map((v) => v.toFixed(1)).join(', ')})`;
const dropLook = new Material({
  matte: true, transparent: true, doubleSided: true, color: '#dfe6ee',
  uniforms: { uFallen: [0, 0, 0], uStreak: [0, -0.2, 0], uRain: 0 },
  vertex: `
    // Relative to the camera, which the box follows without carrying the drops along.
    vec3 p = mod(position + uFallen - uCamera.xyz, ${box}) - ${box} * 0.5;
    float dist = length(p), shown = step(aUv.x, uRain) * smoothstep(0.35, 1.1, dist) * (1.0 - smoothstep(7.5, 10.8, length(p.xz)));
    vec3 across = normalize(cross(uStreak, p + vec3(1e-4)));
    // Never thinner than about a pixel, or it would flicker; fainter instead.
    float width = max(0.0022, dist * 0.0009);
    position = p + uStreak * (aUv.y - 0.5) + across * normal.x * width * step(0.001, shown) + uCamera.xyz - iModel[3].xyz;
    normal = vec3(0.0, 1.0, 0.0);
    tint.a = shown * mix(0.5, 1.0, fract(aUv.x * 713.0));`,
  surface: `
    s.normal = vec3(0.0, 1.0, 0.0);
    // A drop right in front of a lamp would flare up like a spark.
    if (uMisc.x > 0.0) s.albedo *= smoothstep(0.3, 5.0, distance(s.world, uLightPos[0].xyz));
    s.alpha *= 2.6 * s.uv.y * (1.0 - s.uv.y);
    s.emissive = s.albedo * uSkyLight.x * 0.3;`,
});

/** Falling rain around the camera, and the sound of it. How much there is follows `skies.rain`. */
export class Rain extends Component {
  skies = null;
  hero = null;
  eyes = null;

  onAttach() {
    this._drops = this.scene.create({ name: 'Drops', components: [new MeshRenderer({ geometry: dropShape, material: dropLook, castShadow: false, receiveShadow: false })] });
    this._drops.active = false;
    this._fallen = [0, 0, 0];
  }

  onLateUpdate(dt) {
    const { rain } = this.skies, { uniforms } = dropLook, audio = this.engine?.audio;
    this._drops.active = rain > 0.005;
    if (rain > 0.005) {
      this._hiss ??= audio?.noiseLoop({ frequency: 5200, q: 0.35, filter: 'bandpass' });
      this._patter ??= audio?.noiseLoop({ frequency: 950, q: 0.6, filter: 'bandpass' });
    }
    this._hiss?.set({ volume: 0.085 * rain });
    this._patter?.set({ volume: 0.05 * rain });
    if (!this._drops.active) return;
    this._drops.position.copy(this.eyes.entity.position);
    const v = this.hero.body.velocity;
    ['x', 'y', 'z'].forEach((axis, i) => {
      this._fallen[i] = (this._fallen[i] + FALL[axis] * dt) % BOX[i];
      uniforms.uFallen[i] = this._fallen[i];
      // At speed, the rain comes at you.
      uniforms.uStreak[i] = (FALL[axis] - v[axis]) * SMEAR;
    });
    uniforms.uRain = rain;
  }

  onDetach() {
    this._hiss?.stop();
    this._patter?.stop();
  }
}
