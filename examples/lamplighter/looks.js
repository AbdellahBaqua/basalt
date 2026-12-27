// Materials and meshes for Lamplighter. Every pattern is computed in the shader, so there are no image files.
import { Geometry, Material } from '../../src/index.js';

const masonry = `
  // Pick the plane this face lies in: paving on top, courses of blocks on the sides.
  vec3 a = abs(s.localNormal);
  bool top = a.y > 0.6;
  vec3 p = mix(s.local, s.world, uWorldSpace);
  vec2 q = top ? p.xz : (a.x > a.z ? p.zy : p.xy);
  vec2 size = top ? vec2(2.0) : vec2(1.7, 0.85);
  vec2 g = q / size;
  if (!top) g.x += 0.5 * mod(floor(g.y), 2.0);
  vec2 f = fract(g), id = floor(g);
  vec2 d = min(f, 1.0 - f) * size;
  // Measured on p, not q: q jumps where the plane changes, and the jump would show up as dashes.
  float edge = min(d.x, d.y), width = max(length(fwidth(p)), 1e-4);
  float joint = 1.0 - smoothstep(0.018, 0.018 + max(width, 0.02), edge);
  joint *= clamp(0.021 / width, 0.0, 1.0);
  // Rounded edges are worn smooth, which also hides joints that fall exactly on a rim.
  joint *= smoothstep(0.93, 0.995, max(a.x, max(a.y, a.z)));
  float tone = hash(ivec3(id, top ? 1 : 2));
  float grain = noise(p * 2.3) * 0.6 + noise(p * 9.0) * 0.4;
  s.albedo *= mix(0.80, 1.08, tone) * mix(0.82, 1.12, grain);
  s.albedo = mix(s.albedo, s.albedo * vec3(0.42, 0.38, 0.42), joint);
  s.roughness = mix(0.72, 0.92, grain);
  s.ao = 1.0 - 0.5 * joint;
`;

const stone = (color, worldSpace = 1) => new Material({ color, roughness: 0.85, surface: masonry, uniforms: { uWorldSpace: worldSpace } });

export const materials = {
  paving: stone('#e6dac6'),
  // Moving pieces use object space, or the pattern would swim across them.
  movingPaving: stone('#c98f62', 0),
  pier: stone('#b3aaa4'),
  distant: new Material({ color: '#8f8d9c', roughness: 1 }),

  marble: new Material({
    color: '#123c46', roughness: 0.14,
    surface: `
      vec3 d = normalize(s.local);
      float swirl = noise(d * 3.0 + 2.0 * noise(d * 2.0 + 5.0));
      s.albedo = mix(vec3(0.004, 0.030, 0.042), vec3(0.03, 0.17, 0.19), smoothstep(0.3, 0.75, swirl));
      float aa = max(length(fwidth(d)), 1e-4);
      float ring = min(abs(d.x), min(abs(d.y), abs(d.z)));
      float brass = 1.0 - smoothstep(0.055, 0.055 + aa, ring);
      float edge = brass * smoothstep(0.035 - aa, 0.035, ring);
      s.albedo = mix(s.albedo, vec3(0.86, 0.55, 0.22) * (1.0 - 0.7 * edge), brass);
      s.metalness = brass;
      s.roughness = mix(0.12, 0.28, brass);
    `,
  }),

  crate: new Material({
    color: '#c98d58', roughness: 0.8,
    surface: `
      vec3 a = abs(s.localNormal);
      vec2 q = a.y > 0.6 ? s.local.xz : (a.x > 0.6 ? s.local.zy : s.local.xy);
      vec2 b = 0.5 - abs(q);
      float frame = 1.0 - smoothstep(0.10, 0.12, min(b.x, b.y));
      float plank = abs(fract(q.y * 4.0) - 0.5);
      float gap = smoothstep(0.46, 0.5, plank) * (1.0 - frame);
      float grain = noise(vec3(q.x * 3.0, q.y * 26.0, float(a.x > 0.6) * 7.0));
      s.albedo *= mix(0.7, 1.15, grain) * mix(1.0, 0.72, frame) * (1.0 - 0.75 * gap);
      s.roughness = mix(0.65, 0.9, grain);
    `,
  }),

  plank: new Material({
    color: '#b5835a', roughness: 0.85,
    surface: `
      float grain = noise(vec3(s.local.x * 2.0, s.local.y * 9.0, s.local.z * 22.0));
      s.albedo *= mix(0.65, 1.15, grain);
    `,
  }),

  bronze: new Material({
    color: '#8a6238', metalness: 1, roughness: 0.42,
    surface: `
      // Verdigris gathers in patches on the old metal.
      float patina = smoothstep(0.52, 0.72, noise(s.world * 3.1) * 0.6 + noise(s.world * 9.0) * 0.4);
      s.albedo = mix(s.albedo, vec3(0.11, 0.30, 0.26), patina);
      s.metalness = 1.0 - patina;
      s.roughness = mix(0.4, 0.85, patina);
    `,
  }),

  spark: new Material({ color: '#331605', roughness: 0.3, emissive: '#ff9a3d', emissiveIntensity: 5 }),
  bounce: new Material({
    color: '#7c3b2a', roughness: 0.5,
    surface: `
      // Rings that run outward, to say "this throws you".
      float r = length(s.local.xz);
      float wave = smoothstep(0.55, 0.95, sin(r * 9.0 - uTime * 5.0) * 0.5 + 0.5) * step(0.5, s.localNormal.y);
      s.emissive = vec3(1.0, 0.36, 0.12) * wave * 3.0;
    `,
  }),
  bars: new Material({ color: '#6d4a2c', metalness: 1, roughness: 0.35 }),
  veil: new Material({
    color: '#000000', roughness: 1, transparent: true,
    uniforms: { uOpen: 0 },
    surface: `
      // Slow curtains of light, brightest at the threshold.
      vec3 p = vec3(s.local.x * 1.3, s.local.y * 0.45 - uTime * 0.25, uTime * 0.12);
      p.x += 0.9 * noise(p * 1.7 + 9.0);
      float curtain = 0.62 * noise(p * vec3(1.6, 1.0, 1.0)) + 0.38 * noise(p * vec3(4.1, 2.2, 2.0) + 5.0);
      float rise = 1.0 - s.uv.y;
      float glow = smoothstep(0.3, 0.75, curtain) + 0.7 * rise * rise;
      s.emissive = mix(vec3(1.0, 0.36, 0.10), vec3(1.0, 0.70, 0.36), glow) * (0.12 + 1.1 * glow) * uOpen;
      s.alpha = uOpen * 0.8;
    `,
  }),
};

/** Each lamp needs its own glass, because they light up one at a time. */
export const makeGlass = () => new Material({ color: '#cbb89c', roughness: 0.2, emissive: '#ffa04a', emissiveIntensity: 0 });

const cache = new Map();
const once = (key, make) => {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key);
};

export const meshes = {
  slab: (w, h, d, r = 0.12) => once(`slab ${w} ${h} ${d} ${r}`, () => Geometry.roundedBox([w, h, d], r, 2)),
  column: (top, bottom, h) => once(`column ${top} ${bottom} ${h}`, () => Geometry.cylinder(top, bottom, h, 20)),
  ball: (r) => once(`ball ${r}`, () => Geometry.sphere(r, 48)),
  globe: (r) => once(`globe ${r}`, () => Geometry.sphere(r, 24)),
  spark: () => once('spark', () => Geometry.sphere(0.2, 4)),
  veil: (w, h) => once(`veil ${w} ${h}`, () => Geometry.box([w, h, 0.02])),
};

export const dusk = {
  sky: {
    zenith: '#1f4079', horizon: '#a9a3bd', ground: '#5d6a8c',
    glow: '#ff9a55', glowStrength: 1.5, cloudColor: '#d9a7a0', clouds: 0.5, brightness: 0.8,
  },
  fog: { density: 0.035, heightFalloff: 0.13, baseHeight: -9 },
  exposure: 1,
  bloom: { strength: 0.09 },
  vignette: 0.35,
  ambient: 0.9,
};
