// Every shape and material in the game. There are no image or model files: it is all built here.
import { Geometry, Mat4, Material, Quat, Random, Vec3 } from '../../src/index.js';

// ---- Helpers ----

const placed = (geometry, position, rotation = [0, 0, 0], scale = 1) =>
  geometry.transformed(new Mat4().compose(Vec3.from(position), Quat.from(rotation), Vec3.from(scale)));
const join = (...parts) => Geometry.merge(parts);

/** Smooth random values from 0 to 1 in space. */
function valueNoise(x, y, z, seed) {
  const f = [Math.floor(x), Math.floor(y), Math.floor(z)], u = [x - f[0], y - f[1], z - f[2]].map((t) => t * t * (3 - 2 * t));
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    const c = [i & 1, (i >> 1) & 1, i >> 2];
    let h = Math.imul(f[0] + c[0], 374761393) ^ Math.imul(f[1] + c[1], 668265263) ^ Math.imul(f[2] + c[2], 1440662683) ^ Math.imul(seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    const weight = c.reduce((w, on, a) => w * (on ? u[a] : 1 - u[a]), 1);
    sum += weight * (((h ^ (h >>> 16)) >>> 0) / 4294967296);
  }
  return sum;
}

/** A sphere pushed in and out, for rocks and treetops. */
function lump({ radius = 0.5, segments = 16, amount = 0.3, frequency = 2, squash = 1, seed = 1 }) {
  const g = Geometry.sphere(radius, segments), p = g.positions;
  for (let i = 0; i < p.length; i += 3) {
    const [x, y, z] = [p[i], p[i + 1], p[i + 2]].map((v) => (v / radius) * frequency);
    const k = 1 + amount * (valueNoise(x + 9, y + 9, z + 9, seed) + 0.5 * valueNoise(x * 2 + 5, y * 2 + 5, z * 2 + 5, seed) - 0.75) * 2;
    p[i] *= k; p[i + 1] *= k * squash; p[i + 2] *= k;
  }
  const n = g.computeNormals();
  // The sphere has a seam and poles where vertices share a place: give them one normal, or they'd show.
  const shared = new Map(), key = (i) => `${p[i].toFixed(3)},${p[i + 1].toFixed(3)},${p[i + 2].toFixed(3)}`;
  for (let i = 0; i < p.length; i += 3) {
    const v = shared.get(key(i)) ?? new Vec3();
    shared.set(key(i), v.add({ x: n[i], y: n[i + 1], z: n[i + 2] }));
  }
  for (let i = 0; i < p.length; i += 3) {
    const v = shared.get(key(i)), l = v.length() || 1;
    n[i] = v.x / l; n[i + 1] = v.y / l; n[i + 2] = v.z / l;
  }
  return new Geometry({ positions: p, normals: n, uvs: g.uvs, indices: g.indices });
}

// ---- Field ----

export const GRASS_CELL = 2;
export const WIND = [0.83, 0.56];
const BLADES = 300;
/** Share of the blades that is left in the second and third level of detail. */
const MIDDLE = 0.26, FAR = 0.075;

/** Color of the field at a point. The ground and the blades share it, so the edge of the grass can't be seen. */
const fieldColor = (p) => `
  float patchy = noise(${p} * 0.09 + 37.0);
  vec3 field = mix(
    mix(vec3(0.07, 0.128, 0.018), vec3(0.165, 0.2, 0.036), smoothstep(0.25, 0.75, patchy)),
    vec3(0.36, 0.275, 0.075),
    smoothstep(0.42, 0.85, noise(${p} * 0.017) * 0.75 + patchy * 0.25));`;

/** Gusts that roll across the field, 0 to 1. */
const gustAt = (p) => `noise(vec3(${p} * 0.045 - uWind * uTime * 0.3, uTime * 0.12))`;

/** Shared by everything that grows: how far a stem rooted at `root` leans, as a direction times an angle. */
const leaning = `
  float gust = ${gustAt('root.xz')};
  bend += uWind * (0.1 + 0.95 * gust * gust);
  bend += vec2(sin(uTime * 5.0 + k * 60.0 + root.x), cos(uTime * 4.3 + k * 47.0 + root.z)) * 0.05 * (0.4 + gust);
  float trodden = 0.0;
  vec4 feet[4] = vec4[4](uFeet0, uFeet1, uFeet2, uFeet3);
  for (int i = 0; i < 4; i++) {
    vec2 d = root.xz - feet[i].xz;
    float l = length(d), f = (1.0 - smoothstep(0.15, 1.0, l / max(feet[i].w, 0.01))) * step(abs(root.y - feet[i].y), 1.0);
    bend += d / max(l, 0.05) * f * 1.5;
    trodden = max(trodden, f);
  }
  float l = length(bend) + 1e-4, arc = min(l, 1.4) * t;
  vec2 lean = bend / l;
`;

/** Where feet press the grass down: position and radius of the player and the nearest enemies. */
export const growing = { uWind: WIND, uWet: 0, uFeet0: [0, 1e6, 0, 0], uFeet1: [0, 1e6, 0, 0], uFeet2: [0, 1e6, 0, 0], uFeet3: [0, 1e6, 0, 0] };

export const grass = new Material({
  matte: true, doubleSided: true, uniforms: growing,
  // Blades are stored as (root x, height along the blade, root z), with (side, heading, droop) in place of the normal.
  vertex: `
    float k = aUv.x, t = aUv.y, side = normal.x, heading = normal.y;
    vec3 root = (iModel * vec4(position.x, 0.0, position.z, 1.0)).xyz;
    float dist = distance(root.xz, uCamera.xz);
    // Blades drop out one by one with distance, and those that stay get wider to make up for it.
    float reach = k < ${FAR} ? mix(62.0, 38.0, k / ${FAR})
      : k < ${MIDDLE} ? mix(32.0, 18.0, (k - ${FAR}) / ${(MIDDLE - FAR).toFixed(4)})
      : mix(14.0, 6.0, (k - ${MIDDLE}) / ${(1 - MIDDLE).toFixed(4)});
    float keep = 1.0 - smoothstep(reach * 0.72, reach, dist);
    float lush = noise(root.xz * 0.07 + 91.0);
    float height = (0.2 + 0.5 * lush) * mix(0.6, 1.25, fract(k * 91.7)) * keep;
    vec2 bend = vec2(sin(heading), cos(heading)) * normal.z;
    ${leaning}
    height *= 1.0 - 0.45 * trodden;
    vec3 along = vec3(lean.x * sin(arc), cos(arc), lean.y * sin(arc)) * height * t;
    vec2 facing = vec2(cos(heading), -sin(heading)), right = normalize(vec2(uView[0].x, uView[2].x) + 1e-5);
    facing = mix(facing * (dot(facing, right) < 0.0 ? -1.0 : 1.0), right, 0.8 * smoothstep(2.0, 12.0, dist));
    float width = 0.0105 * (1.0 + dist * 0.075) * (1.0 - 0.6 * t * t) * keep;
    position = vec3(position.x, 0.0, position.z) + inverse(mat3(iModel)) * (along + vec3(facing.x, 0.0, facing.y) * side * width);
    normal = vec3(sin(heading) * 0.35, 1.0, cos(heading) * 0.35);
    ${fieldColor('root.xz')}
    tint.rgb = field * mix(0.8, 1.25, fract(k * 37.3)) * (0.9 + 0.45 * gust);`,
  surface: `
    s.normal *= gl_FrontFacing ? 1.0 : -1.0;
    float t = s.uv.y;
    vec3 view = normalize(s.world - uCamera.xyz);
    float through = pow(max(dot(view, uSunDir.xyz), 0.0), 4.0);
    s.ao = mix(0.25, 1.0, t);
    s.albedo *= mix(0.3, 1.3, t) * (1.0 - 0.3 * uWet);
    s.emissive += s.albedo * uSunColor.rgb * (0.05 + 0.5 * through) * t * t * 0.32;`,
});

export const ground = new Material({
  matte: true, uniforms: { uWind: WIND, uWet: 0 },
  surface: `
    vec2 p = s.world.xz;
    vec3 toPoint = s.world - uCamera.xyz;
    float dist = length(toPoint), gust = ${gustAt('p')};
    float tufts = mix(0.5, noise(p * 2.3), 1.0 - smoothstep(25.0, 90.0, dist));
    float clumps = mix(0.5, noise(p * 0.45 + 53.0), 1.0 - smoothstep(120.0, 420.0, dist));
    ${fieldColor('p')}
    // Under the blades it is dark; farther out the ground has to look like the grass that isn't drawn.
    float open = smoothstep(4.0, 48.0, dist);
    s.albedo = field * mix(0.42, (0.62 + 0.3 * tufts + 0.36 * clumps) * (0.82 + 0.42 * gust), open);
    s.albedo *= 1.0 - 0.3 * uWet;
    s.ao = mix(0.5, 0.9, open);
    float through = pow(max(dot(toPoint / dist, uSunDir.xyz), 0.0), 4.0);
    s.emissive += s.albedo * uSunColor.rgb * (0.03 + 0.4 * through) * 0.13 * open;`,
});

/** One square of blades. The first `keep` of them, in a fixed order, so that levels of detail agree with each other. */
function bladePatch(segments, keep) {
  const random = new Random(77), positions = [], normals = [], uvs = [], indices = [];
  for (let i = 0; i < BLADES; i++) {
    const x = random.range(-0.5, 0.5) * GRASS_CELL, z = random.range(-0.5, 0.5) * GRASS_CELL;
    const heading = random.range(0, Math.PI * 2), droop = random.range(0.05, 0.55), k = (i + 0.5) / BLADES;
    if (k >= keep) continue;
    const base = positions.length / 3;
    for (let s = 0; s <= segments; s++) {
      const t = s / segments;
      for (const side of s === segments ? [0] : [-1, 1]) {
        positions.push(x, t, z);
        normals.push(side, heading, droop);
        uvs.push(k, t);
      }
      if (s === segments - 1) indices.push(base + s * 2, base + s * 2 + 1, base + s * 2 + 2);
      else if (s < segments) indices.push(base + s * 2, base + s * 2 + 1, base + s * 2 + 2, base + s * 2 + 2, base + s * 2 + 1, base + s * 2 + 3);
    }
  }
  return new Geometry({ positions, normals, uvs, indices });
}

// Each limit leaves room for half a clump, so a level never starts before the blades it lacks are gone.
export const grassLevels = [
  { geometry: bladePatch(3, 1), material: grass, near: 0, far: 15.5 },
  { geometry: bladePatch(2, MIDDLE), material: grass, near: 15.5, far: 33.5 },
  { geometry: bladePatch(1, FAR), material: grass, near: 33.5, far: 63.5 },
];

const flower = new Material({
  matte: true, doubleSided: true, uniforms: growing,
  // Stored like the grass, except that the normal holds an offset within the flower head and uv.y above 1 marks petals.
  vertex: `
    float k = aUv.x, t = min(aUv.y, 1.0);
    vec3 root = (iModel * vec4(position.x, 0.0, position.z, 1.0)).xyz;
    float dist = distance(root.xz, uCamera.xz), size = length(iModel[1].xyz);
    float keep = size * (1.0 - smoothstep(42.0, 58.0, dist));
    vec2 bend = vec2(0.0);
    ${leaning}
    float height = mix(0.42, 0.78, fract(k * 53.1)) * keep * (1.0 - 0.5 * trodden);
    vec3 along = vec3(lean.x * sin(arc), cos(arc), lean.y * sin(arc)) * height * t;
    position = vec3(position.x, 0.0, position.z) + inverse(mat3(iModel)) * (along + normal * (1.0 + dist * 0.05) * keep);
    normal = vec3(0.0, 1.0, 0.0);
    float petal = step(1.5, aUv.y);
    tint.rgb = petal > 0.5 ? mix(vec3(0.75, 0.42, 0.04), tint.rgb, step(2.5, aUv.y)) : vec3(0.09, 0.15, 0.03);`,
  surface: 's.normal *= gl_FrontFacing ? 1.0 : -1.0; s.emissive += s.albedo * uSunColor.rgb * 0.05;',
});

function flowerPatch() {
  const random = new Random(5), positions = [], normals = [], uvs = [], indices = [];
  const vertex = (x, z, t, dx, dy, dz, k, part) => {
    positions.push(x, t, z);
    normals.push(dx, dy, dz);
    uvs.push(k, part);
    return positions.length / 3 - 1;
  };
  for (let i = 0; i < 13; i++) {
    const x = random.range(-2.2, 2.2), z = random.range(-2.2, 2.2), k = random.next(), tilt = random.range(0.2, 0.6), turn = random.range(0, 7);
    const a = vertex(x, z, 0, -0.004, 0, 0, k, 0), b = vertex(x, z, 0, 0.004, 0, 0, k, 0), c = vertex(x, z, 1, 0, 0, 0, k, 1);
    indices.push(a, b, c);
    // Six petals around a yellow center, facing up and a little to one side.
    const disc = (r, lift, part, n) => {
      const middle = vertex(x, z, 1, 0, lift, 0, k, part), rim = [];
      for (let j = 0; j < n; j++) {
        const angle = turn + (j / n) * Math.PI * 2, out = r * (part > 2.5 && j % 2 ? 0.55 : 1);
        rim.push(vertex(x, z, 1, Math.cos(angle) * out, lift + Math.sin(angle) * out * tilt, Math.sin(angle) * out, k, part));
      }
      rim.forEach((v, j) => indices.push(middle, rim[(j + 1) % n], v));
    };
    disc(0.034, 0, 3, 12);
    disc(0.011, 0.006, 2, 6);
  }
  return new Geometry({ positions, normals, uvs, indices });
}

export const flowerLevels = [{ geometry: flowerPatch(), material: flower, near: 0, far: 60 }];
export const flowerColors = [[0.85, 0.83, 0.74], [0.72, 0.09, 0.05], [0.8, 0.55, 0.05], [0.3, 0.2, 0.62]];

// ---- Ponds ----

/** The first texture coordinate runs from 0 in the middle to 1 at the shore. */
export const water = new Material({
  transparent: true, doubleSided: true, roughness: 0.07,
  surface: `
    float dist = length(s.world - uCamera.xyz), e = 0.15;
    vec3 p = vec3(s.world.xz * 1.5, uTime * 0.7);
    float n = noise(p);
    vec2 slope = vec2(noise(p + vec3(e, 0.0, 0.0)) - n, noise(p + vec3(0.0, e, 0.0)) - n) / e;
    slope *= 0.08 * (1.0 - smoothstep(50.0, 200.0, dist));
    s.normal = vec3(-slope.x, 1.0, -slope.y);
    // Dark in the middle, muddy in the shallows, and a thin bright line along the shore.
    float shallow = smoothstep(0.5, 1.0, s.uv.x);
    s.albedo = mix(vec3(0.012, 0.034, 0.034), vec3(0.075, 0.075, 0.035), shallow);
    s.albedo = mix(s.albedo, vec3(0.5), 0.4 * smoothstep(0.93, 1.0, s.uv.x + 0.08 * (n - 0.5)));
    s.alpha = mix(0.94, 0.65, shallow);`,
});

// ---- Platforms in the sky ----

/** Meters. Forward is -Z, and the top is at height 0. */
export const PAD = { width: 6, length: 9 };
export const padShape = placed(Geometry.roundedBox([PAD.width, 0.3, PAD.length], 0.1, 2), [0, -0.15, 0]);
/** Green, yellow and pink: the first, the second and the third behind a ramp. */
export const padColors = [[0.12, 1, 0.4, 1], [1, 0.75, 0.08, 1], [1, 0.2, 0.6, 1]];
/** A dark slab with a glowing edge, and arrows that run forward along it. */
export const padGlow = new Material({
  matte: true,
  surface: `
    float edge = max(abs(s.local.x) / ${(PAD.width / 2).toFixed(2)}, abs(s.local.z) / ${(PAD.length / 2).toFixed(2)});
    float arrow = step(0.55, fract((s.local.z - abs(s.local.x)) * 0.4 + uTime * 1.5)) * step(abs(s.local.x), 2.1) * step(edge, 0.84);
    s.emissive = s.albedo * (0.2 + 2.4 * smoothstep(0.88, 0.95, edge) + 1.3 * arrow);
    s.albedo *= 0.15;`,
});

// ---- Rocks and trees ----

export const rock = new Material({
  roughness: 0.95,
  surface: `
    float grain = fbm(s.local * 2.6), fine = noise(s.local * 19.0);
    s.albedo = mix(vec3(0.17, 0.165, 0.155), vec3(0.36, 0.34, 0.3), grain) * (0.8 + 0.35 * fine);
    float moss = smoothstep(0.35, 0.75, s.normal.y + 0.5 * grain - 0.25);
    s.albedo = mix(s.albedo, vec3(0.12, 0.155, 0.04) * (0.7 + 0.6 * fine), moss * 0.8);`,
});
export const rockShapes = [1, 2, 3].map((seed) => lump({ radius: 0.55, segments: 18, amount: 0.34, frequency: 1.5, squash: 0.78, seed }));

export const bark = new Material({
  matte: true,
  surface: 'float g = noise(s.local * vec3(16.0, 2.2, 16.0)); s.albedo = mix(vec3(0.05, 0.036, 0.026), vec3(0.17, 0.125, 0.085), g);',
});
export const trunkShape = join(
  placed(Geometry.cylinder(0.13, 0.3, 3.4, 10), [0, 1.6, 0], [0, 0, 3]),
  placed(Geometry.cylinder(0.05, 0.11, 1.9, 7), [0.55, 3.1, 0.1], [0, 0, -42]),
  placed(Geometry.cylinder(0.05, 0.1, 1.7, 7), [-0.6, 3.2, -0.25], [18, 0, 38]),
);
export const leaves = new Material({
  matte: true,
  surface: `
    float big = noise(s.local * 2.1), fine = noise(s.local * 11.0);
    s.albedo = mix(vec3(0.045, 0.085, 0.014), vec3(0.17, 0.2, 0.035), big * 0.55 + fine * 0.45);
    s.normal = normalize(s.normal + (vec3(noise(s.local * 7.0), noise(s.local * 7.0 + 31.0), noise(s.local * 7.0 + 67.0)) - 0.5) * 1.3);
    s.ao = mix(0.3, 1.0, smoothstep(2.6, 5.4, s.local.y)) * (0.55 + 0.45 * fine);
    s.emissive += s.albedo * uSunColor.rgb * 0.02;`,
});
export const crownShapes = [3, 8].map((seed) => {
  const random = new Random(seed);
  return join(...Array.from({ length: 6 }, (_, i) => {
    const a = i * 1.26 + random.range(-0.3, 0.3), out = i === 5 ? 0.1 : random.range(0.9, 1.35);
    const at = [Math.cos(a) * out, i === 5 ? 5.1 : random.range(3.7, 4.5), Math.sin(a) * out];
    return placed(lump({ radius: random.range(1.05, 1.4), segments: 22, amount: 0.3, frequency: 2.6, squash: 0.82, seed: seed * 10 + i }), at);
  }));
});

// ---- Strawmen ----

export const sack = new Material({
  matte: true,
  surface: `
    float weave = 0.5 + 0.25 * sin(s.local.x * 420.0) + 0.25 * sin(s.local.y * 420.0), worn = noise(s.local * 14.0);
    s.albedo = mix(vec3(0.22, 0.15, 0.08), vec3(0.46, 0.35, 0.2), worn) * mix(0.82, 1.0, weave);`,
});
export const coat = new Material({
  matte: true,
  surface: `
    float worn = noise(s.local * 9.0), stripe = smoothstep(0.35, 0.65, noise(vec3(s.local.x * 26.0, s.local.y * 3.0, s.local.z * 26.0)));
    s.albedo = mix(vec3(0.045, 0.04, 0.05), vec3(0.17, 0.1, 0.075), worn) * mix(0.75, 1.1, stripe);`,
});
export const straw = new Material({
  matte: true,
  surface: `
    float fiber = noise(vec3(s.local.x * 90.0, s.local.y * 8.0, s.local.z * 90.0));
    s.albedo = mix(vec3(0.26, 0.17, 0.045), vec3(0.62, 0.45, 0.15), fiber);`,
});
export const pole = new Material({
  matte: true,
  surface: 's.albedo = mix(vec3(0.09, 0.055, 0.03), vec3(0.24, 0.16, 0.09), noise(vec3(s.local.x * 60.0, s.local.y * 5.0, s.local.z * 60.0)));',
});
export const iron = new Material({ color: '#5b5652', metalness: 0.85, roughness: 0.55 });
export const eyes = new Material({ color: '#000000', emissive: '#ff8a24', emissiveIntensity: 9 });

const tuft = (radius, height) => Geometry.cone(radius, height, 7);

/**
 * Parts of a strawman, each modeled around its own center of mass so that it can become a rigid body.
 * `pivot` is where it hangs on the frame, measured from the ground; `offset` is from the pivot to its center.
 */
export const strawmanParts = {
  torso: {
    pivot: [0, 0.86, 0], offset: [0, 0.27, 0], mass: 16, shape: ['box', [0.4, 0.62, 0.26]],
    meshes: [
      { material: coat, geometry: join(
        Geometry.roundedBox([0.42, 0.56, 0.25], 0.1, 2),
        placed(Geometry.cylinder(0.19, 0.3, 0.42, 9), [0, -0.4, 0]),
        placed(Geometry.roundedBox([0.52, 0.12, 0.18], 0.055, 2), [0, 0.22, 0]),
      ) },
      { material: straw, geometry: join(
        placed(tuft(0.13, 0.16), [0, 0.3, 0], [180, 0, 0]), placed(tuft(0.09, 0.2), [0.12, -0.6, 0.12], [170, 0, 14]),
        placed(tuft(0.09, 0.22), [-0.13, -0.6, 0.02], [186, 0, -12]), placed(tuft(0.05, 0.14), [0.09, 0.02, -0.14], [-80, 0, 20]),
      ) },
    ],
  },
  head: {
    pivot: [0, 1.46, 0], offset: [0, 0.2, 0], mass: 4, shape: ['sphere', 0.19],
    meshes: [
      { material: sack, geometry: join(lump({ radius: 0.185, segments: 18, amount: 0.12, frequency: 1.6, squash: 1.14, seed: 4 }), placed(Geometry.cylinder(0.1, 0.13, 0.09, 10), [0, -0.19, 0])) },
      { material: straw, geometry: join(
        placed(Geometry.cylinder(0.33, 0.36, 0.022, 20), [0, 0.12, 0], [4, 0, -5]),
        placed(Geometry.cone(0.2, 0.3, 14), [0.015, 0.27, 0.01], [5, 0, -9]),
      ) },
      { material: eyes, geometry: join(
        placed(Geometry.cone(0.036, 0.05, 3), [-0.068, 0.03, -0.17], [-12, 0, 18], [1, 1, 0.5]),
        placed(Geometry.cone(0.036, 0.05, 3), [0.068, 0.03, -0.17], [-12, 0, -18], [1, 1, 0.5]),
      ) },
    ],
  },
  ...Object.fromEntries([['armL', -1], ['armR', 1]].map(([name, side]) => [name, {
    pivot: [0.25 * side, 1.34, 0], offset: [0, -0.28, 0], mass: 2.5, shape: ['capsule', 0.055, 0.6],
    meshes: [
      { material: coat, geometry: Geometry.cylinder(0.055, 0.095, 0.46, 9) },
      { material: straw, geometry: join(placed(tuft(0.07, 0.22), [0, -0.3, 0], [180, 0, 0]), placed(tuft(0.05, 0.18), [0.02, -0.31, 0.02], [164, 0, 20])) },
    ],
  }])),
  ...Object.fromEntries([['legL', -1], ['legR', 1]].map(([name, side]) => [name, {
    pivot: [0.12 * side, 0.86, 0], offset: [0, -0.42, 0], mass: 4, shape: ['capsule', 0.06, 0.84],
    meshes: [
      { material: pole, geometry: Geometry.cylinder(0.045, 0.035, 0.84, 8) },
      { material: straw, geometry: placed(tuft(0.1, 0.2), [0, -0.33, 0]) },
    ],
  }])),
  // Held in the right hand, so its pivot is measured from that arm's.
  fork: {
    parent: 'armR', pivot: [0, -0.52, 0], offset: [0, 0, -0.3], tilt: [-90, 0, 0], mass: 2, shape: ['capsule', 0.03, 1.5],
    meshes: [
      { material: pole, geometry: Geometry.cylinder(0.016, 0.018, 1.25, 7) },
      { material: iron, geometry: join(
        placed(Geometry.cylinder(0.011, 0.011, 0.2, 6), [0, 0.63, 0], [0, 0, 90]),
        ...[-0.09, 0, 0.09].map((x) => placed(Geometry.cone(0.011, 0.3, 6), [x, 0.77, 0])),
      ) },
    ],
  },
};

// ---- What the player holds ----

const gunmetal = new Material({ color: '#30343b', metalness: 0.9, roughness: 0.38 });
const steel = new Material({
  // Not fully metallic, and never quite flat: a flat face would mirror one patch of blue sky and look painted.
  color: '#e6cda4', metalness: 0.4,
  surface: `
    s.roughness = 0.3 + 0.14 * noise(vec3(s.local.x * 300.0, s.local.y * 6.0, 1.0));
    s.normal += 0.7 * (vec3(noise(vec3(s.local.y * 6.0, 1.0, 2.0)), noise(vec3(s.local.y * 6.0, 7.0, 2.0)), noise(vec3(s.local.y * 6.0, 13.0, 2.0))) - 0.5);
    s.albedo *= 0.8 + 0.35 * smoothstep(0.35, 0.8, abs(s.local.x) / 0.035);`,
});
const brass = new Material({ color: '#c99a45', metalness: 1, roughness: 0.35 });
const walnut = new Material({
  roughness: 0.55,
  surface: 's.albedo = mix(vec3(0.09, 0.04, 0.018), vec3(0.2, 0.1, 0.045), noise(vec3(s.local.x * 70.0, s.local.y * 14.0, s.local.z * 70.0)));',
});
const leather = new Material({
  roughness: 0.75,
  surface: 's.albedo = mix(vec3(0.085, 0.048, 0.026), vec3(0.16, 0.095, 0.052), fbm(s.local * 40.0));',
});
const sleeve = new Material({
  matte: true,
  surface: 's.albedo = vec3(0.075, 0.105, 0.115) * (0.75 + 0.3 * noise(s.local * 30.0) + 0.12 * sin(s.local.x * 900.0) * sin(s.local.y * 900.0));',
});
const paper = new Material({ color: '#efe9dc', matte: true });
const filter = new Material({ color: '#c98f4e', matte: true });
export const ember = new Material({ color: '#1a0a05', emissive: '#ff5a14', emissiveIntensity: 3 });
export const flame = new Material({ color: '#000000', emissive: '#ffb04a', emissiveIntensity: 14 });
export const tracer = new Material({ color: '#000000', emissive: '#ffd9a0', emissiveIntensity: 10 });

/** A forearm that starts at `wrist` and runs back and down. `tilt` is its angle from upright, in degrees. */
const forearm = (wrist, tilt, side) => {
  const a = (tilt * Math.PI) / 180, half = 0.21;
  return { material: sleeve, geometry: placed(Geometry.cylinder(0.041, 0.064, half * 2, 14), [wrist[0] + 0.03 * side, wrist[1] - Math.cos(a) * half, wrist[2] + Math.sin(a) * half], [-tilt, 0, 8 * side]) };
};

/** A closed fist around something upright. */
const fist = (side, tilt) => [
  { material: leather, geometry: join(
    placed(Geometry.roundedBox([0.062, 0.088, 0.07], 0.024, 3), [0.006 * side, 0, 0.012]),
    ...[0, 1, 2, 3].map((i) => placed(Geometry.capsule(0.0125, 0.064, 10), [-0.004 * side, 0.031 - i * 0.0215, -0.03], [0, 0, 90])),
    placed(Geometry.capsule(0.0135, 0.066, 10), [-0.026 * side, 0.038, -0.004], [62, 0, 12 * side]),
  ) },
  forearm([0.005 * side, -0.01, 0.04], tilt, side),
];

/** Forward is -Z and the grip is at the origin. */
export const pistol = {
  hand: fist(1, 62),
  body: [
    { material: gunmetal, geometry: join(
      placed(Geometry.roundedBox([0.03, 0.03, 0.17], 0.005, 2), [0, 0.058, -0.052]),
      placed(Geometry.roundedBox([0.01, 0.006, 0.055], 0.0025, 1), [0, 0.018, -0.062]),
      placed(Geometry.roundedBox([0.01, 0.034, 0.006], 0.0025, 1), [0, 0.034, -0.09]),
      placed(Geometry.roundedBox([0.006, 0.02, 0.006], 0.002, 1), [0, 0.034, -0.052], [16, 0, 0]),
    ) },
    { material: walnut, geometry: placed(Geometry.roundedBox([0.031, 0.108, 0.046], 0.01, 3), [0, 0, 0.012], [14, 0, 0]) },
  ],
  slide: [
    { material: gunmetal, geometry: join(
      placed(Geometry.roundedBox([0.032, 0.034, 0.205], 0.006, 2), [0, 0.09, -0.052]),
      placed(Geometry.roundedBox([0.004, 0.009, 0.01], 0.001, 1), [0, 0.111, -0.142]),
      placed(Geometry.roundedBox([0.006, 0.009, 0.008], 0.001, 1), [-0.0075, 0.111, 0.036]),
      placed(Geometry.roundedBox([0.006, 0.009, 0.008], 0.001, 1), [0.0075, 0.111, 0.036]),
    ) },
    { material: brass, geometry: placed(Geometry.cylinder(0.0075, 0.0075, 0.01, 12), [0, 0.09, -0.156], [90, 0, 0]) },
  ],
  muzzle: [0, 0.09, -0.17],
  port: [0.02, 0.1, -0.04],
};
export const magazineShape = Geometry.roundedBox([0.024, 0.1, 0.036], 0.005, 2);
export const casingShape = Geometry.cylinder(0.006, 0.0065, 0.024, 8);
export { gunmetal, brass };

/** Two bevels meeting in a ridge, tapering to a point. Upright, with the guard at the origin. */
function swordBlade(length, width, thickness) {
  const w = width / 2, t = thickness / 2, shoulder = length * 0.86, positions = [];
  const ring = (y, k) => [[w * k, y, 0], [0, y, t * k], [-w * k, y, 0], [0, y, -t * k]];
  const low = ring(0, 1), high = ring(shoulder, 0.8), tip = [0, length, 0];
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    for (const v of [low[i], high[i], low[j], low[j], high[i], high[j], high[i], tip, high[j]]) positions.push(...v);
  }
  return new Geometry({ positions, uvs: new Float32Array((positions.length / 3) * 2) });
}

export const sword = {
  hand: fist(1, 24),
  body: [
    { material: steel, geometry: placed(swordBlade(0.95, 0.07, 0.015), [0, 0.085, 0]) },
    { material: brass, geometry: join(
      placed(Geometry.roundedBox([0.21, 0.024, 0.036], 0.009, 3), [0, 0.072, 0]),
      placed(Geometry.sphere(0.021, 14), [0, -0.105, 0]),
    ) },
    { material: walnut, geometry: placed(Geometry.cylinder(0.0135, 0.0155, 0.17, 12), [0, -0.012, 0]) },
  ],
};

const moved = (meshes, position) => meshes.map(({ material, geometry }) => ({ material, geometry: placed(geometry, position) }));
const olive = new Material({ roughness: 0.6, surface: 's.albedo = vec3(0.095, 0.11, 0.045) * (0.8 + 0.4 * noise(s.local * 22.0));' });
const signal = new Material({ color: '#c2402a', roughness: 0.5 });
const lens = new Material({ color: '#16324a', metalness: 0.6, roughness: 0.08, emissive: '#2a6f9c', emissiveIntensity: 0.35 });
/** Along the line of fire: from `front` to `back` in z, at a height above the grip. */
const tube = (radius, front, back, height, wide = radius) => placed(Geometry.cylinder(wide, radius, back - front, 18), [0, height, (front + back) / 2], [90, 0, 0]);

/** Forward is -Z and the grip is at the origin. `sight` is the height of the scope. */
export const sniper = {
  hand: [...fist(1, 62), ...moved(fist(-1, 40), [0, -0.012, -0.34])],
  body: [
    { material: gunmetal, geometry: join(
      tube(0.0125, -0.98, -0.18, 0.072), tube(0.02, -1.05, -0.95, 0.072),
      placed(Geometry.roundedBox([0.04, 0.058, 0.3], 0.008, 2), [0, 0.064, -0.09]),
      placed(Geometry.roundedBox([0.026, 0.09, 0.07], 0.006, 2), [0, 0, -0.11], [8, 0, 0]),
      placed(Geometry.cylinder(0.006, 0.006, 0.06, 8), [0.045, 0.07, 0.02], [0, 0, 70]), placed(Geometry.sphere(0.012, 10), [0.075, 0.06, 0.02]),
      tube(0.019, -0.24, 0.06, 0.142), tube(0.029, -0.32, -0.23, 0.142), tube(0.025, 0.05, 0.1, 0.142),
      ...[-0.17, 0].map((z) => placed(Geometry.box([0.014, 0.05, 0.022]), [0, 0.108, z])),
    ) },
    { material: walnut, geometry: join(
      placed(Geometry.roundedBox([0.046, 0.044, 0.38], 0.014, 3), [0, 0.046, -0.37]),
      placed(Geometry.roundedBox([0.034, 0.1, 0.05], 0.012, 3), [0, 0, 0.012], [16, 0, 0]),
      placed(Geometry.roundedBox([0.04, 0.085, 0.28], 0.016, 3), [0, 0.022, 0.2], [6, 0, 0]),
      placed(Geometry.roundedBox([0.026, 0.08, 0.034], 0.01, 3), [0, -0.012, -0.34]),
    ) },
    { material: lens, geometry: join(tube(0.026, -0.323, -0.319, 0.142), tube(0.022, 0.099, 0.103, 0.142)) },
  ],
  sight: 0.142,
  muzzle: [0, 0.072, -1.07],
};

/** Stands for itself in the air, and looks out of the bazooka before that. Forward is -Z, the middle at the origin. */
export const rocket = [
  { material: olive, geometry: join(tube(0.045, -0.12, 0.2, 0), ...[0, 90].map((a) => placed(Geometry.box([0.2, 0.008, 0.1]), [0, 0, 0.17], [0, 0, a]))) },
  { material: signal, geometry: join(placed(Geometry.cone(0.062, 0.2, 18), [0, 0, -0.27], [-90, 0, 0]), tube(0.062, -0.17, -0.1, 0, 0.045)) },
];

export const bazooka = {
  hand: [...fist(1, 62), ...moved(fist(-1, 40), [0, -0.012, -0.3])],
  body: [
    { material: olive, geometry: join(tube(0.066, -0.56, 0.5, 0.125), tube(0.066, 0.5, 0.64, 0.125, 0.105), tube(0.078, -0.6, -0.54, 0.125)) },
    { material: gunmetal, geometry: join(
      ...[-0.34, 0.24].map((z) => tube(0.071, z - 0.015, z + 0.015, 0.125)),
      placed(Geometry.roundedBox([0.012, 0.07, 0.014], 0.003, 1), [-0.05, 0.215, -0.42]), placed(Geometry.torus(0.024, 0.004, 18, 8), [-0.05, 0.265, -0.42]),
    ) },
    { material: walnut, geometry: join(...[0.012, -0.3].map((z) => placed(Geometry.roundedBox([0.032, 0.12, 0.044], 0.012, 3), [0, 0, z], [12, 0, 0]))) },
    ...rocket.slice(1).map(({ material, geometry }) => ({ material, geometry: placed(geometry, [0, 0.125, -0.46]) })),
  ],
  muzzle: [0, 0.125, -0.8],
};

/** The hand that smokes: the cigarette sits between two raised fingers. */
export const smokingHand = [
  { material: leather, geometry: join(
    placed(Geometry.roundedBox([0.074, 0.078, 0.034], 0.016, 3), [0, 0, 0]),
    placed(Geometry.capsule(0.0115, 0.078, 10), [0.012, 0.062, -0.012], [-24, 0, -3]),
    placed(Geometry.capsule(0.0115, 0.08, 10), [-0.013, 0.064, -0.012], [-24, 0, 3]),
    placed(Geometry.capsule(0.012, 0.05, 10), [-0.031, 0.036, -0.02], [-78, 0, 0]),
    placed(Geometry.capsule(0.013, 0.062, 10), [0.036, 0.014, -0.018], [-40, 0, -34]),
  ) },
  forearm([0, -0.03, 0.005], 42, -1),
];
/** Lies along -Z from the fingers to the burning end; `paper` shrinks as it burns. */
export const cigarette = {
  length: 0.07,
  filter: { material: filter, geometry: placed(Geometry.cylinder(0.0048, 0.0048, 0.026, 10), [0, 0, 0.013], [90, 0, 0]) },
  paper: { material: paper, geometry: placed(Geometry.cylinder(0.0048, 0.0048, 1, 10), [0, 0, -0.5], [90, 0, 0]) },
  ember: { material: ember, geometry: Geometry.sphere(0.0052, 10) },
};
export const lighter = { material: brass, geometry: Geometry.roundedBox([0.03, 0.05, 0.014], 0.004, 2) };
export const flameShape = placed(lump({ radius: 0.011, segments: 10, amount: 0.05, squash: 2.1 }), [0, 0.022, 0]);

// ---- The board ----

const grip = new Material({ matte: true, surface: 's.albedo = vec3(0.022) * (0.6 + 0.9 * noise(s.local * 420.0));' });
const painted = new Material({
  roughness: 0.35,
  // Broad bands across the belly, so that a flip can be read at a glance.
  surface: `
    float band = s.local.z * 5.2 + s.local.x * 1.6;
    float k = fract(band * 0.25) * 4.0;
    s.albedo = k < 1.0 ? vec3(0.62, 0.09, 0.03) : k < 2.0 ? vec3(0.83, 0.42, 0.06) : k < 3.0 ? vec3(0.86, 0.76, 0.52) : vec3(0.03, 0.2, 0.22);`,
});
const rubber = new Material({ color: '#e9dfc4', roughness: 0.5 });
/** Three slabs: a flat deck, and a nose and tail that turn up. */
const deck = (y, thickness, inset) => join(
  placed(Geometry.roundedBox([0.24 - inset, thickness, 0.56], thickness * 0.45, 2), [0, y, 0]),
  placed(Geometry.roundedBox([0.232 - inset, thickness, 0.2], thickness * 0.45, 2), [0, y + 0.028, -0.362], [18, 0, 0]),
  placed(Geometry.roundedBox([0.232 - inset, thickness, 0.2], thickness * 0.45, 2), [0, y + 0.028, 0.362], [-18, 0, 0]),
);
/** Forward is -Z; the origin is the middle of the deck. */
export const board = [
  { material: grip, geometry: deck(0.008, 0.008, 0.004) },
  { material: painted, geometry: deck(-0.002, 0.014, 0) },
  { material: gunmetal, geometry: join(...[-0.2, 0.2].flatMap((z) => [
    placed(Geometry.roundedBox([0.06, 0.03, 0.08], 0.008, 1), [0, -0.022, z]),
    placed(Geometry.cylinder(0.009, 0.009, 0.2, 8), [0, -0.045, z], [0, 0, 90]),
  ])) },
  { material: rubber, geometry: join(...[-0.2, 0.2].flatMap((z) => [-0.092, 0.092].map((x) => placed(Geometry.cylinder(0.034, 0.034, 0.042, 14), [x, -0.05, z], [0, 0, 90])))) },
];

// ---- The stall ----

const timber = new Material({
  matte: true,
  surface: `
    float plank = floor(s.local.x * 7.0) + floor(s.local.y * 5.5) * 0.0;
    float grain = noise(vec3(s.local.x * 40.0, s.local.y * 5.0, s.local.z * 40.0));
    s.albedo = mix(vec3(0.05, 0.12, 0.1), vec3(0.08, 0.19, 0.155), 0.5 * fract(plank * 0.618) + 0.5 * grain);
    s.albedo *= smoothstep(0.0, 0.05, fract(s.local.x * 7.0)) * 0.5 + 0.5;`,
});
const boards = new Material({ matte: true, surface: 's.albedo = mix(vec3(0.17, 0.1, 0.05), vec3(0.33, 0.21, 0.11), noise(vec3(s.local.x * 6.0, s.local.y * 50.0, s.local.z * 50.0)));' });
const canvas = new Material({ matte: true, surface: 's.albedo = fract(s.local.x * 1.8 + 0.25) < 0.5 ? vec3(0.62, 0.1, 0.045) : vec3(0.8, 0.72, 0.55);' });
const chalk = new Material({ color: '#f1ebdc', matte: true });
const cork = new Material({ color: '#cc8a45', matte: true });
const lamp = new Material({ color: '#000000', emissive: '#ffbf66', emissiveIntensity: 5 });
const pennant = new Material({
  color: '#c23a1c', matte: true, doubleSided: true,
  vertex: `
    float out_ = max(0.0, position.x - 1.3);
    position.z += sin(out_ * 5.0 - uTime * 6.0) * 0.12 * out_;`,
});

/** A row of packs in one color, spread over the three shelves. */
const packs = (hex, row) => ({
  material: new Material({ color: hex, matte: true }),
  geometry: join(...[1.41, 1.83, 2.2].flatMap((y, shelf) => Array.from({ length: 4 }, (_, i) =>
    placed(Geometry.box([0.075, 0.12, 0.035]), [-1.15 + (((i * 5 + row + shelf * 2) % 20) * 2.3) / 19, y, -0.62 + (i % 2) * 0.03], [0, (row * 7 + i * 5) % 11 - 5, 0])))),
});

/** The counter faces +Z, and the floor is at height 0. */
export const kiosk = [
  { material: timber, geometry: join(
    placed(Geometry.box([2.8, 1.08, 0.1]), [0, 0.52, 0.85]),
    ...[-1.35, 1.35].map((x) => placed(Geometry.box([0.1, 1.08, 1.7]), [x, 0.52, 0])),
    placed(Geometry.box([2.8, 2.55, 0.08]), [0, 1.27, -0.86]),
  ) },
  { material: boards, geometry: join(
    placed(Geometry.box([2.78, 2.1, 1.78]), [0, -1.02, 0]),
    placed(Geometry.roundedBox([3, 0.06, 0.52], 0.015, 1), [0, 1.09, 0.76]),
    ...[-1.35, 1.35].map((x) => placed(Geometry.box([0.09, 2.6, 0.09]), [x, 1.3, 0.84])),
    ...[1.33, 1.75, 2.12].map((y) => placed(Geometry.box([2.6, 0.035, 0.24]), [0, y, -0.7])),
  ) },
  { material: canvas, geometry: join(
    placed(Geometry.box([3.3, 0.05, 2.5]), [0, 2.66, 0.22], [11, 0, 0]),
    placed(Geometry.box([3.3, 0.24, 0.03]), [0, 2.31, 1.45]),
  ) },
  // The sign: a cigarette as long as an arm, on a dark board.
  { material: timber, geometry: placed(Geometry.roundedBox([2.1, 0.5, 0.06], 0.02, 1), [0, 3.02, 0.75]) },
  { material: chalk, geometry: placed(Geometry.cylinder(0.075, 0.075, 1.05, 14), [-0.12, 3.02, 0.84], [0, 0, 90]) },
  { material: cork, geometry: placed(Geometry.cylinder(0.077, 0.077, 0.42, 14), [0.61, 3.02, 0.84], [0, 0, 90]) },
  { material: lamp, geometry: join(placed(Geometry.sphere(0.076, 12), [-0.65, 3.02, 0.84]), placed(Geometry.sphere(0.07, 12), [0.95, 2.02, 0.55])) },
  { material: gunmetal, geometry: placed(Geometry.cylinder(0.025, 0.035, 6.6, 10), [1.3, 3.3, -0.95]) },
  { material: pennant, geometry: placed(Geometry.plane(1.5, 0.62, 12), [2.05, 6.2, -0.95], [90, 0, 0]) },
  ...['#efe9dc', '#24232a', '#5f93bd', '#6b3d1d', '#e3ab2b'].map(packs),
];
