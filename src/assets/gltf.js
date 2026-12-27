import { Entity } from '../core/entity.js';
import { Geometry } from '../graphics/geometry.js';
import { Material, Texture } from '../graphics/material.js';
import { MeshRenderer, Skin } from '../graphics/components.js';
import { AnimationClip, Animator } from './animation.js';
import { Mat4 } from '../math/mat4.js';
import { Vec3 } from '../math/vec3.js';
import { Quat } from '../math/quat.js';

const SUPPORTED = new Set(['KHR_materials_emissive_strength', 'KHR_mesh_quantization']);
const COMPONENTS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const PATHS = { translation: 'position', rotation: 'rotation', scale: 'scale' };

export async function loadGltf(url) {
  const base = new URL(url, globalThis.location?.href);
  const response = await fetch(base);
  if (!response.ok) throw new Error(`Could not load ${url}: ${response.status} ${response.statusText}`);
  return parseGltf(await response.arrayBuffer(), base.href);
}

/**
 * Reads glTF 2.0, binary or JSON.
 * Covers meshes, PBR materials, textures, the node hierarchy, skins and animations.
 * Morph targets, cameras, lights and compressed meshes are not supported; a file that
 * can't be shown correctly without one of those extensions is rejected with a clear error.
 */
export async function parseGltf(buffer, baseUrl = '') {
  const { json, binary } = split(buffer);
  if (!json.asset?.version?.startsWith('2')) throw new Error(`Only glTF 2.0 is supported, this file says ${json.asset?.version}`);
  const missing = (json.extensionsRequired ?? []).filter((e) => !SUPPORTED.has(e));
  if (missing.length) throw new Error(`This glTF file needs unsupported extensions: ${missing.join(', ')}. Export it again without them.`);

  const buffers = await Promise.all((json.buffers ?? []).map(async (b, i) => {
    if (b.uri === undefined) {
      if (i !== 0 || !binary) throw new Error(`Buffer ${i} has no data`);
      return binary;
    }
    const response = await fetch(b.uri.startsWith('data:') ? b.uri : new URL(b.uri, baseUrl));
    if (!response.ok) throw new Error(`Could not load ${b.uri}: ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }));
  const viewBytes = (i) => {
    const v = json.bufferViews[i];
    return buffers[v.buffer].subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength);
  };
  const read = (i, normalize) => readAccessor(json, i, viewBytes, normalize);

  const images = await Promise.all((json.images ?? []).map(async (image) => {
    let blob;
    if (image.bufferView !== undefined) {
      blob = new Blob([viewBytes(image.bufferView)], { type: image.mimeType });
    } else {
      const response = await fetch(image.uri.startsWith('data:') ? image.uri : new URL(image.uri, baseUrl));
      if (!response.ok) throw new Error(`Could not load ${image.uri}: ${response.status}`);
      blob = await response.blob();
    }
    return createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  }));

  const textures = new Map();
  const texture = (info, srgb) => {
    if (!info) return null;
    const key = `${info.index}:${srgb}`;
    if (!textures.has(key)) {
      const t = json.textures[info.index], s = json.samplers?.[t.sampler] ?? {};
      if (t.source === undefined) return null;
      textures.set(key, new Texture(images[t.source], {
        srgb, flipY: false, wrap: s.wrapS === 33071 ? 'clamp' : 'repeat', filter: s.magFilter === 9728 ? 'nearest' : 'linear',
      }));
    }
    return textures.get(key);
  };

  const materials = (json.materials ?? []).map((m) => {
    const pbr = m.pbrMetallicRoughness ?? {}, base = pbr.baseColorFactor ?? [1, 1, 1, 1];
    return new Material({
      color: base, opacity: base[3], metalness: pbr.metallicFactor ?? 1, roughness: pbr.roughnessFactor ?? 1,
      map: texture(pbr.baseColorTexture, true),
      ormMap: texture(pbr.metallicRoughnessTexture, false),
      normalMap: texture(m.normalTexture, false), normalScale: m.normalTexture?.scale ?? 1,
      emissive: m.emissiveFactor ?? [0, 0, 0],
      emissiveIntensity: m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1,
      emissiveMap: texture(m.emissiveTexture, true),
      transparent: m.alphaMode === 'BLEND', alphaTest: m.alphaMode === 'MASK' ? m.alphaCutoff ?? 0.5 : 0,
      doubleSided: m.doubleSided ?? false,
    });
  });
  // Roughness maps often leave the occlusion channel unset unless the file says it is shared.
  json.materials?.forEach((m, i) => {
    const orm = m.pbrMetallicRoughness?.metallicRoughnessTexture;
    if (orm && m.occlusionTexture?.index !== orm.index) materials[i].surface = 's.ao = 1.0;';
  });
  let fallback;

  const meshes = (json.meshes ?? []).map((mesh) => mesh.primitives.filter((p) => (p.mode ?? 4) === 4).map((p) => {
    const a = p.attributes;
    const optional = (name, normalize) => (a[name] === undefined ? undefined : read(a[name], normalize));
    let colors = optional('COLOR_0', true);
    if (colors && json.accessors[a.COLOR_0].type === 'VEC3') colors = widen(colors);
    return {
      geometry: new Geometry({
        positions: read(a.POSITION, true), normals: optional('NORMAL', true), uvs: optional('TEXCOORD_0', true), colors,
        joints: optional('JOINTS_0', false), weights: optional('WEIGHTS_0', true),
        indices: p.indices === undefined ? undefined : read(p.indices, false),
      }),
      material: p.material === undefined ? (fallback ??= new Material()) : materials[p.material],
    };
  }));

  const animations = (json.animations ?? []).map((anim, i) => new AnimationClip(anim.name ?? `animation${i}`, anim.channels
    .filter((c) => PATHS[c.target.path] && c.target.node !== undefined)
    .map((c) => {
      const s = anim.samplers[c.sampler];
      return { node: c.target.node, path: PATHS[c.target.path], times: read(s.input, true), values: read(s.output, true), interpolation: s.interpolation ?? 'LINEAR' };
    })));

  const skins = (json.skins ?? []).map((s) => {
    const identity = new Float32Array(s.joints.length * 16);
    for (let i = 0; i < s.joints.length; i++) identity.set(new Mat4().m, i * 16);
    return { joints: s.joints, inverseBind: s.inverseBindMatrices === undefined ? identity : read(s.inverseBindMatrices, true) };
  });

  return new Model({ json, meshes, materials, animations, skins });
}

/** A loaded file. It can be placed in scenes any number of times; copies share meshes and materials. */
export class Model {
  constructor(parts) { Object.assign(this, parts); }

  get animationNames() { return this.animations.map((a) => a.name); }

  /**
   * Adds a copy to a scene and returns its root entity. If the file has animations,
   * the root gets an Animator: `root.get(Animator).play('Walk')`.
   */
  instantiate(scene, { castShadow = true, receiveShadow = true, ...options } = {}) {
    const { json } = this;
    const root = new Entity({ name: 'Model', ...options });
    const nodes = new Map();
    const build = (index, parent) => {
      const n = json.nodes[index], e = new Entity({ name: n.name ?? `node${index}` });
      if (n.matrix) {
        const m = new Mat4();
        m.m.set(n.matrix);
        m.decompose(e.position, e.rotation, e.scale);
      } else {
        if (n.translation) e.position = Vec3.from(n.translation);
        if (n.rotation) e.rotation = Quat.from(n.rotation);
        if (n.scale) e.scale = Vec3.from(n.scale);
      }
      e.setParent(parent);
      nodes.set(index, e);
      for (const c of n.children ?? []) build(c, e);
    };
    const top = json.scenes?.[json.scene ?? 0]?.nodes ?? json.nodes?.map((_, i) => i) ?? [];
    for (const i of top) build(i, root);

    const skins = this.skins.map((s) => new Skin(s.joints.map((j) => nodes.get(j)), s.inverseBind));
    for (const [index, entity] of nodes) {
      const n = json.nodes[index];
      if (n.mesh === undefined) continue;
      for (const { geometry, material } of this.meshes[n.mesh]) {
        entity.add(new MeshRenderer({ geometry, material, castShadow, receiveShadow, skin: n.skin === undefined ? null : skins[n.skin] }));
      }
    }
    if (this.animations.length) root.add(new Animator({ clips: this.animations, targets: nodes }));
    return scene.add(root, options.parent);
  }
}

function split(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 12 || view.getUint32(0, true) !== 0x46546c67) {
    return { json: JSON.parse(new TextDecoder().decode(buffer)), binary: null };
  }
  let json, binary = null;
  for (let at = 12; at < view.getUint32(8, true);) {
    const length = view.getUint32(at, true), type = view.getUint32(at + 4, true), bytes = new Uint8Array(buffer, at + 8, length);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(bytes));
    else if (type === 0x004e4942) binary ??= bytes;
    at += 8 + length;
  }
  return { json, binary };
}

/** Copies an accessor into a tightly packed array; `normalize` converts integer formats to floats. */
function readAccessor(json, index, viewBytes, normalize) {
  const a = json.accessors[index], Type = COMPONENTS[a.componentType], size = SIZES[a.type];
  if (a.sparse) throw new Error('Sparse glTF accessors are not supported. Export the file again without them.');
  if (!size) throw new Error(`Unsupported accessor type ${a.type}`);
  const out = new Type(a.count * size);
  if (a.bufferView !== undefined) {
    const bytes = viewBytes(a.bufferView), stride = json.bufferViews[a.bufferView].byteStride ?? size * Type.BYTES_PER_ELEMENT;
    const row = size * Type.BYTES_PER_ELEMENT, target = new Uint8Array(out.buffer);
    for (let i = 0, from = a.byteOffset ?? 0; i < a.count; i++, from += stride) target.set(bytes.subarray(from, from + row), i * row);
  }
  if (!normalize || Type === Float32Array) return out;
  const scale = a.normalized ? { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 }[a.componentType] ?? 1 : 1;
  return Float32Array.from(out, (v) => Math.max(v / scale, a.normalized ? -1 : -Infinity));
}

function widen(rgb) {
  const out = new Float32Array((rgb.length / 3) * 4);
  for (let i = 0, o = 0; i < rgb.length; i += 3, o += 4) { out.set(rgb.subarray(i, i + 3), o); out[o + 3] = 1; }
  return out;
}
