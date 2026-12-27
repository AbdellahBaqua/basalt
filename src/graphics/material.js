import { color } from '../math/util.js';

let nextMaterialId = 1;
let nextTextureId = 1;

/**
 * Image data for the GPU. Uploaded on first use.
 * Set `srgb` for anything that holds colors; leave it off for normal and roughness maps.
 */
export class Texture {
  /** @param {TexImageSource | {width: number, height: number, data: Uint8Array | Uint8ClampedArray}} source */
  constructor(source, { srgb = true, wrap = 'repeat', filter = 'linear', mipmaps = true, flipY = false } = {}) {
    this.id = nextTextureId++;
    this.version = 0;
    this.source = source;
    this.srgb = srgb;
    this.wrap = wrap;
    this.filter = filter;
    this.mipmaps = mipmaps;
    this.flipY = flipY;
  }

  /** Call after drawing into the source canvas again. */
  markDirty() { this.version++; }

  /** Draws a texture with canvas 2D: `Texture.fromCanvas(256, 256, (ctx) => { ... })`. */
  static fromCanvas(width, height, draw, options) {
    const canvas = new OffscreenCanvas(width, height);
    draw(canvas.getContext('2d'), width, height);
    return new Texture(canvas, options);
  }
}

/**
 * Physically based material.
 *
 * `surface` takes a GLSL snippet that can change any property per pixel. It is the body of
 * `void surface(inout Surface s)`, where `s` has: albedo, metalness, roughness, normal, emissive,
 * alpha, ao, and the read-only world, local, localNormal and uv. `local` is in object space with
 * scale applied, so patterns move with the object but don't stretch.
 *
 * `vertex` is the body of `void displace(inout vec3 position, inout vec3 normal, inout vec4 tint)`, in
 * object space. It can also read `aUv` and the object's world matrix, `iModel`.
 * Both can read `uTime` and anything listed in `uniforms` (numbers, 2-4 element arrays, textures).
 * `noise(vec3)` and `fbm(vec3)` are available too.
 */
export class Material {
  /** `matte` leaves out highlights and reflections, which makes things that cover much of the screen cheaper. */
  constructor({
    matte = false,
    color: baseColor = '#ffffff', metalness = 0, roughness = 0.6, emissive = '#000000', emissiveIntensity = 1,
    opacity = 1, transparent = false, alphaTest = 0, doubleSided = false, uvScale = [1, 1],
    map = null, normalMap = null, normalScale = 1, ormMap = null, emissiveMap = null,
    surface = '', vertex = '', uniforms = {}, depthWrite = !transparent,
  } = {}) {
    this.id = nextMaterialId++;
    this.matte = matte;
    this.color = color(baseColor);
    this.metalness = metalness;
    this.roughness = roughness;
    this.emissive = color(emissive);
    this.emissiveIntensity = emissiveIntensity;
    this.opacity = opacity;
    this.transparent = transparent;
    this.alphaTest = alphaTest;
    this.doubleSided = doubleSided;
    this.depthWrite = depthWrite;
    this.uvScale = uvScale;
    this.map = map;
    this.normalMap = normalMap;
    this.normalScale = normalScale;
    /** Occlusion in red, roughness in green, metalness in blue: the glTF layout. */
    this.ormMap = ormMap;
    this.emissiveMap = emissiveMap;
    this.surface = surface;
    this.vertex = vertex;
    this.uniforms = uniforms;
  }

  setColor(value) { this.color = color(value); return this; }
  setEmissive(value, intensity = this.emissiveIntensity) {
    this.emissive = color(value);
    this.emissiveIntensity = intensity;
    return this;
  }
}
