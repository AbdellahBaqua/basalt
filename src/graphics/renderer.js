import { Vec3 } from '../math/vec3.js';
import { Mat4 } from '../math/mat4.js';
import { DEG2RAD } from '../math/util.js';
import { Texture } from './material.js';
import { MeshRenderer, InstancedMesh, INSTANCE_FLOATS, Light } from './components.js';
import { ParticleEmitter } from './particles.js';
import { DebugLines } from './debug.js';
import { createProgram, createTexture2D, createCubeMap, createFramebuffer } from './gpu.js';
import * as S from './shaders.js';

const { FRAME, UNITS, MAX_LIGHTS, MAX_CASCADES } = S;
const CLOUD_SIZE = 512;
const SKY_SIZE = 256;
const ENV_SIZE = 128;
const ENV_LEVELS = 6;
const BLOOM_LEVELS = 6;

const PRESETS = {
  low: { maxPixelRatio: 1, msaa: 0, shadowSize: 1024, cascades: 2, anisotropy: 2 },
  medium: { maxPixelRatio: 1, msaa: 4, shadowSize: 2048, cascades: 3, anisotropy: 4 },
  high: { maxPixelRatio: 2, msaa: 4, shadowSize: 2048, cascades: 3, anisotropy: 8 },
};

const FLAG = { MAP: 1, NORMAL: 2, ORM: 4, EMISSIVE: 8, ALPHA_TEST: 16, TRANSPARENT: 32, SKINNED: 64, SHADOW: 128, COLORS: 256, DEPTH: 512, MATTE: 1024 };
const DEFINES = {
  [FLAG.MAP]: 'USE_MAP', [FLAG.NORMAL]: 'USE_NORMAL_MAP', [FLAG.ORM]: 'USE_ORM_MAP', [FLAG.EMISSIVE]: 'USE_EMISSIVE_MAP',
  [FLAG.ALPHA_TEST]: 'ALPHA_TEST', [FLAG.TRANSPARENT]: 'TRANSPARENT', [FLAG.SKINNED]: 'SKINNED', [FLAG.SHADOW]: 'RECEIVE_SHADOW',
  [FLAG.COLORS]: 'VERTEX_COLORS', [FLAG.DEPTH]: 'DEPTH_PASS', [FLAG.MATTE]: 'MATTE',
};

const skyColors = (sky) => [...sky.zenith, ...sky.horizon, ...sky.ground, ...sky.cloudColor, ...sky.glow.map((c) => c * sky.glowStrength)];

/**
 * Forward renderer: cascaded sun shadows, physically based shading, light from the sky, HDR with
 * MSAA, bloom and tone mapping. Meshes that share a geometry and a material are instanced automatically.
 */
export class Renderer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{quality?: 'low'|'medium'|'high', shadowDistance?: number, renderScale?: number}} [options]
   * Any field of a quality preset can be overridden too: maxPixelRatio, msaa, shadowSize, cascades, anisotropy.
   */
  constructor(canvas, { quality = 'medium', shadowDistance = 70, renderScale = 1, ...overrides } = {}) {
    if (!PRESETS[quality]) throw new Error(`Unknown quality "${quality}" (use ${Object.keys(PRESETS).join(', ')})`);
    this.canvas = canvas;
    this.settings = { ...PRESETS[quality], ...overrides };
    this.settings.cascades = Math.min(this.settings.cascades, MAX_CASCADES);
    this.shadowDistance = shadowDistance;
    /** Fraction of the canvas resolution to render at. Lower it when the GPU can't keep up. */
    this.renderScale = renderScale;
    /** Lines to draw this frame: `renderer.debug.line(a, b, '#f00')`. */
    this.debug = new DebugLines();
    this.stats = { drawCalls: 0, triangles: 0, instances: 0, width: 0, height: 0 };

    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('WebGL2 is not available. Update the browser, or turn on hardware acceleration.');
    this.gl = gl;
    this.lost = false;
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; });
    canvas.addEventListener('webglcontextrestored', () => { this._init(); this.lost = false; });
    this._init();
  }

  /** Creates every GPU object. Runs again if the browser takes the context away and gives it back. */
  _init() {
    const gl = this.gl;
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('This GPU cannot render to floating-point textures (EXT_color_buffer_float)');
    this._aniso = gl.getExtension('EXT_texture_filter_anisotropic');

    // GPU copies of engine resources. Weak, so dropping a mesh or texture frees its memory.
    this._geometries = new WeakMap();
    this._textures = new WeakMap();
    this._skins = new WeakMap();
    this._materials = new WeakMap();
    this._programs = new Map();
    this._started = null;
    this._frame = 0;
    this._target = null;

    this._frameData = new Float32Array(FRAME.size);
    this._frameBuffer = gl.createBuffer();
    gl.bindBuffer(gl.UNIFORM_BUFFER, this._frameBuffer);
    gl.bufferData(gl.UNIFORM_BUFFER, this._frameData.byteLength, gl.DYNAMIC_DRAW);
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, this._frameBuffer);

    this._instances = new Float32Array(INSTANCE_FLOATS * 256);
    this._instanceBuffer = gl.createBuffer();
    this._emptyVao = gl.createVertexArray();
    this._particles = this._createStream([[0, 4], [1, 4]], 1);
    this._lines = this._createStream([[0, 3], [1, 3]], 0);

    const program = (vertex, fragment) => createProgram(gl, vertex, fragment);
    this._cloudBake = program(S.fullscreenVertex, S.cloudBakeFragment);
    this._skyBake = program(S.fullscreenVertex, S.skyBakeFragment);
    this._envFilter = program(S.fullscreenVertex, S.envFilterFragment);
    this._skyProgram = program(S.fullscreenVertex, S.skyFragment);
    this._particleProgram = program(S.particleVertex, S.particleFragment);
    this._lineProgram = program(S.lineVertex, S.lineFragment);
    this._bloomDown = program(S.fullscreenVertex, S.bloomDownFragment);
    this._bloomUp = program(S.fullscreenVertex, S.bloomUpFragment);
    this._composite = program(S.fullscreenVertex, S.compositeFragment);

    this._initShadows();
    this._initEnvironment();
    gl.enable(gl.CULL_FACE);
    gl.depthFunc(gl.LEQUAL);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  _initShadows() {
    const gl = this.gl, { shadowSize: size, cascades } = this.settings;
    this._shadowMap = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + UNITS.uShadowMap);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this._shadowMap);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.DEPTH_COMPONENT24, size, size, cascades);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this._cascades = Array.from({ length: cascades }, (_, i) => ({
      matrix: new Mat4(),
      batches: new BatchList(),
      instanced: [],
      framebuffer: createFramebuffer(gl, () => {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, this._shadowMap, 0, i);
        gl.drawBuffers([gl.NONE]);
        gl.readBuffer(gl.NONE);
      }),
    }));
    this._opaque = new BatchList();
    this._instanced = [];
    this._visible = [];
    this._transparent = [];
  }

  _initEnvironment() {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + UNITS.uMap);
    this._clouds = createCubeMap(gl, gl.R16F, CLOUD_SIZE, Math.log2(CLOUD_SIZE) + 1);
    this._skySource = createCubeMap(gl, gl.RGBA16F, SKY_SIZE, Math.log2(SKY_SIZE) + 1);
    // Light from the sky, twice: one set is in use while the other is being made.
    this._skyLight = [0, 1].map(() => ({
      environment: createCubeMap(gl, gl.RGBA16F, ENV_SIZE, ENV_LEVELS), irradiance: createCubeMap(gl, gl.RGBA16F, 16, 1),
    }));
    this._baked = null;
    this._cloudsBaked = false;
    this._bakeSteps = [];
    this._bakeFramebuffer = gl.createFramebuffer();
  }

  /** The shape of the clouds. It never changes, so once is enough. */
  _bakeClouds() {
    const gl = this.gl;
    this._cloudsBaked = true;
    this._beginBake(this._cloudBake.program);
    this._bakeFaces(this._cloudBake, this._clouds, CLOUD_SIZE, 0);
    this._bind(UNITS.uMap, this._clouds, gl.TEXTURE_CUBE_MAP);
    gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
    this._bind(UNITS.uMap, null, gl.TEXTURE_CUBE_MAP);
  }

  /** Vertex array over one buffer that is refilled every frame. */
  _createStream(attributes, divisor) {
    const gl = this.gl, vao = gl.createVertexArray(), buffer = gl.createBuffer();
    const stride = attributes.reduce((n, [, size]) => n + size, 0) * 4;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    let offset = 0;
    for (const [location, size] of attributes) {
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset);
      gl.vertexAttribDivisor(location, divisor);
      offset += size * 4;
    }
    gl.bindVertexArray(null);
    return { vao, buffer, data: new Float32Array(1024) };
  }

  /** Draws a scene as seen by a camera. */
  render(scene, camera) {
    if (this.lost) return;
    this._frame++;
    this.stats.drawCalls = this.stats.triangles = this.stats.instances = 0;
    this._resize();
    const { width, height } = this._target;
    camera.update(this.canvas.width / this.canvas.height);

    const sun = this._findSun(scene);
    this._setupCascades(camera, sun);
    this._collect(scene, camera, sun);
    if (this._started !== scene) this._startPrograms(scene);
    this._updateSky(scene.environment, sun);
    this._writeFrame(scene, camera, sun);
    this._bindShared();

    if (sun.shadows) this._drawShadows();

    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._target.framebuffer);
    gl.viewport(0, 0, width, height);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    for (const batch of this._instanced) this._drawBatch(batch, 0);
    for (const batch of this._opaque.active) this._drawBatch(batch, 0);
    this._drawSky(scene.environment.sky, sun);
    gl.enable(gl.BLEND);
    for (const batch of this._transparent) this._drawBatch(batch, FLAG.TRANSPARENT);
    this._drawParticles(scene, camera);
    gl.disable(gl.BLEND);
    this._drawLines();

    this._resolve();
    this._post(scene.environment);
    this.debug.clear();
  }

  // ---- Frame setup ----

  _resize() {
    const gl = this.gl, canvas = this.canvas;
    const ratio = Math.min(globalThis.devicePixelRatio || 1, this.settings.maxPixelRatio);
    const cw = Math.max(1, Math.round(canvas.clientWidth * ratio)), ch = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const width = Math.max(1, Math.round(cw * this.renderScale)), height = Math.max(1, Math.round(ch * this.renderScale));
    if (this._target?.width === width && this._target?.height === height) return;
    this._deleteTarget();
    this.stats.width = width;
    this.stats.height = height;

    gl.activeTexture(gl.TEXTURE0 + UNITS.uMap);
    const t = (this._target = { width, height, renderbuffers: [], bloom: [] });
    t.color = createTexture2D(gl, gl.RGBA16F, width, height);
    const supported = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) ?? [];
    const samples = Math.max(0, ...[...supported].filter((n) => n <= this.settings.msaa));
    const renderbuffer = (format, attachment) => {
      const rb = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, rb);
      t.renderbuffers.push(rb);
    };
    const attachColor = () => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.color, 0);
    if (samples > 1) t.resolve = createFramebuffer(gl, attachColor);
    t.framebuffer = createFramebuffer(gl, () => {
      if (samples > 1) renderbuffer(gl.RGBA16F, gl.COLOR_ATTACHMENT0);
      else attachColor();
      renderbuffer(gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT);
    });

    let w = width, h = height;
    for (let i = 0; i < BLOOM_LEVELS && Math.min(w, h) > 8; i++) {
      w = Math.max(1, w >> 1);
      h = Math.max(1, h >> 1);
      const texture = createTexture2D(gl, gl.R11F_G11F_B10F, w, h);
      const framebuffer = createFramebuffer(gl, () => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0));
      t.bloom.push({ texture, framebuffer, width: w, height: h });
    }
  }

  _deleteTarget() {
    const gl = this.gl, t = this._target;
    if (!t) return;
    for (const rb of t.renderbuffers) gl.deleteRenderbuffer(rb);
    for (const b of [...t.bloom, { texture: t.color, framebuffer: t.framebuffer }]) {
      gl.deleteTexture(b.texture);
      gl.deleteFramebuffer(b.framebuffer);
    }
    if (t.resolve) gl.deleteFramebuffer(t.resolve);
  }

  _findSun(scene) {
    const sun = { direction: new Vec3(0.3, 0.8, 0.5).normalize(), color: [0, 0, 0], shadows: false };
    for (const light of scene.query(Light)) {
      if (light.type !== 'directional' || !light.enabled || !light.entity.visible) continue;
      const m = light.entity.worldMatrix.m;
      sun.direction.set(m[8], m[9], m[10]).normalize();
      sun.color = light.color.map((c) => c * light.intensity);
      // Too faint to cast a shadow anyone could see, as the moon is while it rises.
      sun.shadows = light.castShadow && Math.max(...sun.color) > 0.02;
      break;
    }
    return sun;
  }

  /**
   * Keeps the light from the sky in step with the sky. A new scene gets it at once; after that, changes are worked
   * out in the background, one small step per frame, and take effect when all of it is done.
   */
  _updateSky(environment, sun) {
    const { sky } = environment, was = this._baked;
    if (!this._cloudsBaked) this._bakeClouds();
    if (was?.environment !== environment) {
      this._bakeSteps = this._bakeSky(environment, sun);
      while (this._bakeSteps.length) this._bakeSteps.shift()();
      return;
    }
    if (!this._bakeSteps.length) {
      const colors = skyColors(sky), slack = 0.02 * Math.max(...sky.zenith, ...sky.horizon, 1e-3);
      const same = was.sun.dot(sun.direction) > 0.9999 && Math.abs(was.clouds - sky.clouds) < 0.02 && colors.every((c, i) => Math.abs(c - was.colors[i]) < slack);
      if (same) return;
      this._bakeSteps = this._bakeSky(environment, sun);
    }
    this._bakeSteps.shift()();
  }

  /** The steps that make a new set of light from the sky as it is now. Brightness is left out: it applies later. */
  _bakeSky(environment, sun) {
    const gl = this.gl, filter = this._envFilter, sky = { ...environment.sky }, direction = sun.direction.clone();
    this._baked = { environment, colors: skyColors(sky), clouds: sky.clouds, sun: direction };
    const blur = (roughness, texture, size, level, from = 0, to = 6) => {
      this._beginBake(filter.program);
      this._bind(UNITS.uMap, this._skySource, gl.TEXTURE_CUBE_MAP);
      gl.uniform1i(filter.uniforms.uSource, UNITS.uMap);
      gl.uniform1f(filter.uniforms.uSourceSize, SKY_SIZE);
      gl.uniform1f(filter.uniforms.uRoughness, roughness);
      this._bakeFaces(filter, texture, size, level, from, to);
      this._bind(UNITS.uMap, null, gl.TEXTURE_CUBE_MAP);
    };
    const next = this._skyLight[1], level = (n, from, to) => blur(n / (ENV_LEVELS - 1), next.environment, ENV_SIZE >> n, n, from, to);
    return [
      () => {
        this._beginBake(this._skyBake.program);
        this._setSky(this._skyBake.uniforms, sky, direction);
        this._bakeFaces(this._skyBake, this._skySource, SKY_SIZE, 0);
        this._bind(UNITS.uMap, this._skySource, gl.TEXTURE_CUBE_MAP);
        gl.generateMipmap(gl.TEXTURE_CUBE_MAP);
        this._bind(UNITS.uMap, null, gl.TEXTURE_CUBE_MAP);
      },
      () => { level(0); level(1, 0, 1); },
      () => level(1, 1, 3),
      () => level(1, 3, 5),
      () => { level(1, 5, 6); level(2); },
      () => {
        for (let n = 3; n < ENV_LEVELS; n++) level(n);
        blur(-1, next.irradiance, 16, 0);
        this._skyLight.reverse();
      },
    ];
  }

  _beginBake(program) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._bakeFramebuffer);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this._emptyVao);
    gl.useProgram(program);
  }

  _bakeFaces({ uniforms }, texture, size, level, from = 0, to = 6) {
    const gl = this.gl;
    gl.viewport(0, 0, size, size);
    for (let face = from; face < to; face++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + face, texture, level);
      gl.uniform1i(uniforms.uFace, face);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }

  /** Hands a sky to one of the two programs that draw it, along with the shape of the clouds. */
  _setSky(u, sky, sun) {
    const gl = this.gl;
    this._bind(UNITS.uMap, this._clouds, gl.TEXTURE_CUBE_MAP);
    gl.uniform1i(u.uClouds, UNITS.uMap);
    gl.uniform3fv(u.uZenith, sky.zenith);
    gl.uniform3fv(u.uHorizon, sky.horizon);
    gl.uniform3fv(u.uGround, sky.ground);
    gl.uniform3fv(u.uGlow, sky.glow.map((c) => c * sky.glowStrength));
    gl.uniform3fv(u.uCloudColor, sky.cloudColor);
    gl.uniform3f(u.uSun, sun.x, sun.y, sun.z);
    gl.uniform3f(u.uCover, sky.clouds, Math.cos(sky.cloudTurn), Math.sin(sky.cloudTurn));
  }

  /** Fits one square shadow volume around each slice of the view. */
  _setupCascades(camera, sun) {
    if (!sun.shadows) return;
    const { shadowSize, cascades } = this.settings;
    const z = sun.direction;
    const x = new Vec3().crossVectors(Math.abs(z.y) > 0.99 ? new Vec3(1, 0, 0) : new Vec3(0, 1, 0), z).normalize();
    const y = new Vec3().crossVectors(z, x);
    const near = Math.max(camera.near, 0.5), far = Math.min(this.shadowDistance, camera.far);
    let start = camera.near;
    this._cascades.forEach((c, i) => {
      const t = (i + 1) / cascades;
      const end = 0.75 * near * (far / near) ** t + 0.25 * (near + (far - near) * t);
      const inverse = new Mat4().invertFrom(new Mat4().multiplyMatrices(camera.projectionFor(start, end), camera.view));
      const corners = [];
      for (let k = 0; k < 8; k++) corners.push(new Vec3(k & 1 ? 1 : -1, k & 2 ? 1 : -1, k & 4 ? 1 : -1).applyMat4(inverse));
      const center = corners.reduce((sum, p) => sum.add(p), new Vec3()).scale(1 / 8);
      // A sphere keeps its size as the camera turns, and whole-texel moves keep edges from crawling.
      const r = Math.ceil(Math.max(...corners.map((p) => p.distanceTo(center))) * 16) / 16;
      const texel = (2 * r) / shadowSize;
      const cx = Math.round(center.dot(x) / texel) * texel, cy = Math.round(center.dot(y) / texel) * texel, cz = center.dot(z);
      const m = c.matrix.m, k = 1 / r;
      m[0] = x.x * k; m[4] = x.y * k; m[8] = x.z * k; m[12] = -cx * k;
      m[1] = y.x * k; m[5] = y.y * k; m[9] = y.z * k; m[13] = -cy * k;
      m[2] = -z.x * k; m[6] = -z.y * k; m[10] = -z.z * k; m[14] = cz * k;
      m[3] = m[7] = m[11] = 0; m[15] = 1;
      Object.assign(c, { x, y, z, cx, cy, cz, r, texel, far: end });
      start = end;
    });
  }

  /** Sorts what is visible into batches, one list per pass, and fills the shared instance buffer. */
  _collect(scene, camera, sun) {
    this._opaque.reset();
    this._transparent.length = 0;
    for (const c of this._cascades) c.batches.reset();
    const opaque = this._visible, transparent = [], eye = camera.position;
    opaque.length = 0;

    for (const r of scene.query(MeshRenderer)) {
      if (!r.enabled || !r.entity.visible) continue;
      const g = r.geometry, mat = r.material, m = r.entity.worldMatrix.m;
      let x, y, z, radius;
      if (r.skin) {
        // A pose can reach far outside the bind-pose bounds, so skinned meshes are always drawn.
        r.skin.update(this._frame);
        ({ 12: x, 13: y, 14: z } = m);
        radius = Infinity;
      } else {
        const c = g.center;
        x = m[0] * c.x + m[4] * c.y + m[8] * c.z + m[12];
        y = m[1] * c.x + m[5] * c.y + m[9] * c.z + m[13];
        z = m[2] * c.x + m[6] * c.y + m[10] * c.z + m[14];
        radius = g.radius * maxScale(m, 0);
      }
      if (camera.frustum.intersectsSphere(x, y, z, radius)) {
        r._distance = Math.hypot(x - eye.x, y - eye.y, z - eye.z);
        if (mat.transparent) {
          transparent.push(r);
        } else {
          // Large objects count from their near side, or the ground underfoot would come last.
          if (radius < Infinity) r._distance -= radius;
          opaque.push(r);
        }
      }
      if (sun.shadows && r.castShadow && !mat.transparent) {
        for (const c of this._cascades) if (inCascade(c, x, y, z, radius)) c.batches.add(r);
      }
    }
    // Near to far, so that whatever ends up hidden is skipped before it is shaded.
    opaque.sort((a, b) => a._distance - b._distance);
    for (const r of opaque) this._opaque.add(r);
    // Far to near, because each one blends over what is behind it.
    transparent.sort((a, b) => b._distance - a._distance);
    for (const r of transparent) {
      const last = this._transparent.at(-1);
      if (last && last.key === batchKey(r)) last.items.push(r);
      else this._transparent.push(new Batch(batchKey(r), r));
    }

    const lists = [this._opaque.active, this._transparent, ...this._cascades.map((c) => c.batches.active)];
    let total = 0;
    for (const list of lists) for (const b of list) { b.first = total; b.count = b.items.length; total += b.count; }
    const inView = this._cullInstances(scene, camera, sun);
    for (const b of inView) { b.first = total; total += b.count; }
    if (total * INSTANCE_FLOATS > this._instances.length) this._instances = new Float32Array(total * INSTANCE_FLOATS * 1.5);
    const data = this._instances;
    for (const list of lists) {
      for (const b of list) {
        let o = b.first * INSTANCE_FLOATS;
        for (const r of b.items) {
          // Joint matrices already include the world transform.
          const m = r.skin ? IDENTITY : r.entity.worldMatrix.m, t = r.tint;
          data.set(m, o);
          for (let k = 0; k < 3; k++) data[o + k * 4 + 3] = m[12 + k] - Math.fround(m[12 + k]);
          data[o + 16] = t[0]; data[o + 17] = t[1]; data[o + 18] = t[2]; data[o + 19] = t[3] ?? 1;
          o += INSTANCE_FLOATS;
        }
      }
    }
    for (const { source, first, count, visible } of inView) {
      for (let i = 0, o = first * INSTANCE_FLOATS; i < count; i++, o += INSTANCE_FLOATS) {
        const from = visible[i] * INSTANCE_FLOATS;
        for (let k = 0; k < INSTANCE_FLOATS; k++) data[o + k] = source[from + k];
      }
    }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this._instanceBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, total * INSTANCE_FLOATS), gl.STREAM_DRAW);
  }

  /** Picks the instances of each InstancedMesh that are in view, and in range of the shadows if they cast any. */
  _cullInstances(scene, camera, sun) {
    const all = [], eye = camera.position;
    this._instanced.length = 0;
    for (const c of this._cascades) c.instanced.length = 0;
    for (const mesh of scene.query(InstancedMesh)) {
      if (!mesh.enabled || !mesh.entity.visible || !mesh.count) continue;
      const { data, count, geometry: g } = mesh, near = mesh.near ** 2, far = mesh.far ** 2;
      const views = [{ list: this._instanced, sees: (x, y, z, r) => camera.frustum.intersectsSphere(x, y, z, r) }];
      if (sun.shadows && mesh.castShadow) {
        for (const c of this._cascades) views.push({ list: c.instanced, sees: (x, y, z, r) => inCascade(c, x, y, z, r) });
      }
      const pools = (mesh._visible ??= []);
      views.forEach(({ list, sees }, v) => {
        if (!(pools[v]?.length >= count)) pools[v] = new Uint32Array(count);
        const visible = pools[v], c = g.center;
        let found = 0;
        for (let i = 0, o = 0; i < count; i++, o += INSTANCE_FLOATS) {
          const px = data[o + 12], pz = data[o + 14], d = (px - eye.x) ** 2 + (pz - eye.z) ** 2;
          if (d < near || d >= far) continue;
          const x = data[o] * c.x + data[o + 4] * c.y + data[o + 8] * c.z + px;
          const y = data[o + 1] * c.x + data[o + 5] * c.y + data[o + 9] * c.z + data[o + 13];
          const z = data[o + 2] * c.x + data[o + 6] * c.y + data[o + 10] * c.z + pz;
          if (sees(x, y, z, g.radius * maxScale(data, o))) visible[found++] = i;
        }
        if (!found) return;
        const batch = {
          geometry: g, material: mesh.material, skin: null, flipped: false, receiveShadow: mesh.receiveShadow,
          source: data, visible, count: found, first: 0,
        };
        list.push(batch);
        all.push(batch);
      });
    }
    return all;
  }

  _writeFrame(scene, camera, sun) {
    const f = this._frameData, env = scene.environment, { fog } = env;
    const near = nearCamera.copy(camera.viewProjection).m, { x, y, z } = camera.position, eye = [x, y, z].map(Math.fround);
    for (let row = 0; row < 4; row++) near[12 + row] += near[row] * eye[0] + near[4 + row] * eye[1] + near[8 + row] * eye[2];
    f.set(near, FRAME.viewProj);
    f.set(camera.view.m, FRAME.view);
    f.set(nearCameraInverse.invertFrom(nearCamera).m, FRAME.invViewProj);
    if (sun.shadows) {
      this._cascades.forEach((c, i) => {
        // Clip space runs -1 to 1 and texture lookups 0 to 1, so fold the change into the matrix.
        const m = c.matrix.m, o = FRAME.shadow + i * 16;
        for (let col = 0; col < 4; col++) {
          for (let row = 0; row < 3; row++) f[o + col * 4 + row] = m[col * 4 + row] * 0.5 + (col === 3 ? 0.5 : 0);
          f[o + col * 4 + 3] = m[col * 4 + 3];
        }
        f[FRAME.cascadeFar + i] = c.far;
        f[FRAME.cascadeTexel + i] = c.texel;
      });
    }
    const p = camera.position;
    f.set([p.x, p.y, p.z, scene.time % 3600], FRAME.camera);
    f.set([sun.direction.x, sun.direction.y, sun.direction.z, sun.shadows ? 1 : 0], FRAME.sunDir);
    f.set([...sun.color, this.settings.cascades], FRAME.sunColor);
    f.set([fog.density, fog.heightFalloff, fog.baseHeight, env.ambient * env.sky.brightness], FRAME.fog);
    f.set([env.sky.brightness, env.sky.stars, fog.slope[0], fog.slope[1]], FRAME.skyLight);

    const lights = [];
    for (const l of scene.query(Light)) {
      if (l.type === 'directional' || !l.enabled || !l.entity.visible || l.intensity <= 0) continue;
      const m = l.entity.worldMatrix.m;
      if (!camera.frustum.intersectsSphere(m[12], m[13], m[14], l.range)) continue;
      lights.push({ l, m, d: Math.hypot(m[12] - p.x, m[13] - p.y, m[14] - p.z) - l.range });
    }
    lights.sort((a, b) => a.d - b.d);
    lights.length = Math.min(lights.length, MAX_LIGHTS);
    lights.forEach(({ l, m }, i) => {
      f.set([m[12], m[13], m[14], l.range], FRAME.lightPos + i * 4);
      f.set(l.color.map((c) => c * l.intensity), FRAME.lightColor + i * 4);
      const n = 1 / (Math.hypot(m[8], m[9], m[10]) || 1);
      f.set([-m[8] * n, -m[9] * n, -m[10] * n, 0], FRAME.lightDir + i * 4);
      if (l.type === 'spot') {
        const outer = Math.cos((l.angle / 2) * DEG2RAD), inner = Math.cos((l.angle / 2) * (1 - Math.min(l.softness, 0.99)) * DEG2RAD);
        const scale = 1 / Math.max(inner - outer, 1e-4);
        f.set([scale, -outer * scale, 0, 0], FRAME.lightSpot + i * 4);
      } else {
        f.set([0, 1, 0, 0], FRAME.lightSpot + i * 4);
      }
    });
    f.set([lights.length, ENV_LEVELS - 1, 1 / this.settings.shadowSize, camera.far], FRAME.misc);

    const gl = this.gl;
    gl.bindBuffer(gl.UNIFORM_BUFFER, this._frameBuffer);
    gl.bufferSubData(gl.UNIFORM_BUFFER, 0, f);
  }

  _bindShared() {
    this._bind(UNITS.uIrradiance, this._skyLight[0].irradiance, this.gl.TEXTURE_CUBE_MAP);
    this._bind(UNITS.uEnvironment, this._skyLight[0].environment, this.gl.TEXTURE_CUBE_MAP);
  }

  _bind(unit, texture, target = this.gl.TEXTURE_2D) {
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(target, texture);
  }

  // ---- Passes ----

  _drawShadows() {
    const gl = this.gl, size = this.settings.shadowSize;
    // The map can't be bound for reading while it is being drawn into.
    this._bind(UNITS.uShadowMap, null, gl.TEXTURE_2D_ARRAY);
    gl.viewport(0, 0, size, size);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 2);
    for (const c of this._cascades) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, c.framebuffer);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      for (const batch of c.batches.active) this._drawBatch(batch, FLAG.DEPTH, c.matrix);
      for (const batch of c.instanced) this._drawBatch(batch, FLAG.DEPTH, c.matrix);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
    this._bind(UNITS.uShadowMap, this._shadowMap, gl.TEXTURE_2D_ARRAY);
  }

  /** The program for a batch. It may still be in the works. */
  _batchProgram({ geometry, material, skin, receiveShadow }, extraFlags) {
    const depth = (extraFlags & FLAG.DEPTH) !== 0;
    let flags = extraFlags | this._materialFlags(material);
    if (skin) flags |= FLAG.SKINNED;
    if (geometry.colors) flags |= FLAG.COLORS;
    if (receiveShadow && !depth) flags |= FLAG.SHADOW;
    if (depth) flags &= ~(FLAG.NORMAL | FLAG.ORM | FLAG.EMISSIVE | FLAG.MATTE) & (material.alphaTest > 0 ? ~0 : ~FLAG.MAP);
    return this._program(material, flags);
  }

  /** Starts every program that the first picture of a scene needs, so that they are built side by side and not in turn. */
  _startPrograms(scene) {
    this._started = scene;
    for (const batch of [...this._instanced, ...this._opaque.active]) this._batchProgram(batch, 0);
    for (const batch of this._transparent) this._batchProgram(batch, FLAG.TRANSPARENT);
    for (const c of this._cascades) for (const batch of [...c.batches.active, ...c.instanced]) this._batchProgram(batch, FLAG.DEPTH);
  }

  _drawBatch(batch, extraFlags, lightMatrix) {
    const gl = this.gl, { geometry, material, skin, flipped } = batch, depth = (extraFlags & FLAG.DEPTH) !== 0;
    const mesh = this._geometry(geometry);
    const { program, uniforms: u, samplers } = this._batchProgram(batch, extraFlags);

    gl.useProgram(program);
    if (lightMatrix) { lightFloats.set(lightMatrix.m); gl.uniformMatrix4fv(u.uLightMatrix, false, lightFloats); }
    if (skin) this._bindSkin(skin);
    if (u.uColor) gl.uniform4f(u.uColor, material.color[0], material.color[1], material.color[2], material.opacity);
    if (u.uParams) gl.uniform4f(u.uParams, material.metalness, material.roughness, material.normalScale, material.alphaTest);
    if (u.uUvScale) gl.uniform2f(u.uUvScale, material.uvScale[0], material.uvScale[1]);
    if (u.uEmissive) {
      const e = material.emissive, k = material.emissiveIntensity;
      gl.uniform3f(u.uEmissive, e[0] * k, e[1] * k, e[2] * k);
    }
    if (u.uMap) this._bind(UNITS.uMap, this._texture(material.map));
    if (u.uNormalMap) this._bind(UNITS.uNormalMap, this._texture(material.normalMap));
    if (u.uOrmMap) this._bind(UNITS.uOrmMap, this._texture(material.ormMap));
    if (u.uEmissiveMap) this._bind(UNITS.uEmissiveMap, this._texture(material.emissiveMap));
    this._setCustomUniforms(material, u, samplers);

    if (material.doubleSided) gl.disable(gl.CULL_FACE);
    if (flipped) gl.frontFace(gl.CW);
    if (!depth) gl.depthMask(material.depthWrite);

    gl.bindVertexArray(mesh.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this._instanceBuffer);
    const base = batch.first * INSTANCE_FLOATS * 4;
    for (let i = 0; i < 5; i++) gl.vertexAttribPointer(6 + i, 4, gl.FLOAT, false, INSTANCE_FLOATS * 4, base + i * 16);
    const count = batch.count;
    if (mesh.indexType) gl.drawElementsInstanced(gl.TRIANGLES, mesh.count, mesh.indexType, 0, count);
    else gl.drawArraysInstanced(gl.TRIANGLES, 0, mesh.count, count);

    if (material.doubleSided) gl.enable(gl.CULL_FACE);
    if (flipped) gl.frontFace(gl.CCW);
    if (!depth && !material.depthWrite) gl.depthMask(true);
    this.stats.drawCalls++;
    this.stats.triangles += (mesh.count / 3) * count;
    if (!depth) this.stats.instances += count;
  }

  _drawSky(sky, sun) {
    const gl = this.gl, { program, uniforms: u } = this._skyProgram;
    gl.useProgram(program);
    this._setSky(u, sky, sun.direction);
    gl.uniform3fv(u.uSunDisc, sun.color.map((c) => c * 12));
    gl.depthMask(false);
    this._fullscreen();
    this._bind(UNITS.uMap, null, gl.TEXTURE_CUBE_MAP);
  }

  _drawParticles(scene, camera) {
    const emitters = [...scene.query(ParticleEmitter)].filter((e) => e.count > 0 && e.enabled && e.entity.visible);
    if (!emitters.length) return;
    // Far to near, so smoke in front covers what is behind it.
    const distance = (e) => e.entity.getWorldPosition(new Vec3()).distanceToSq(camera.position);
    if (emitters.length > 1) emitters.sort((a, b) => distance(b) - distance(a));
    const gl = this.gl, s = this._particles;
    const total = emitters.reduce((n, e) => n + e.count, 0);
    if (total * 8 > s.data.length) s.data = new Float32Array(total * 12);
    let end = 0;
    for (const e of emitters) end = e.write(s.data, end, scene.environment.particleLight);
    gl.useProgram(this._particleProgram.program);
    gl.bindVertexArray(s.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, s.data.subarray(0, end), gl.STREAM_DRAW);
    gl.depthMask(false);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, total);
    gl.depthMask(true);
    this.stats.drawCalls++;
  }

  _drawLines() {
    const lines = this.debug;
    if (!lines.count) return;
    const gl = this.gl, s = this._lines;
    gl.useProgram(this._lineProgram.program);
    gl.bindVertexArray(s.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, s.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, lines.data.subarray(0, lines.count * 6), gl.STREAM_DRAW);
    gl.drawArrays(gl.LINES, 0, lines.count);
    this.stats.drawCalls++;
  }

  _resolve() {
    const gl = this.gl, t = this._target;
    if (!t.resolve) return;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, t.framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.resolve);
    gl.blitFramebuffer(0, 0, t.width, t.height, 0, 0, t.width, t.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, [gl.COLOR_ATTACHMENT0, gl.DEPTH_ATTACHMENT]);
  }

  _post(env) {
    const gl = this.gl, t = this._target, strength = env.bloom.strength;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    if (strength > 0 && t.bloom.length) {
      const down = this._bloomDown;
      gl.useProgram(down.program);
      gl.uniform1i(down.uniforms.uSource, UNITS.uMap);
      let source = { texture: t.color, width: t.width, height: t.height };
      t.bloom.forEach((level, i) => {
        gl.uniform1f(down.uniforms.uFirst, i === 0 ? 1 : 0);
        this._blur(down, source, level);
        source = level;
      });
      const up = this._bloomUp;
      gl.useProgram(up.program);
      gl.uniform1i(up.uniforms.uSource, UNITS.uMap);
      gl.enable(gl.BLEND);
      // Blend half of each blurrier level into the next, so the result keeps its brightness.
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      gl.blendColor(0, 0, 0, 0.55);
      for (let i = t.bloom.length - 1; i > 0; i--) this._blur(up, t.bloom[i], t.bloom[i - 1]);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.BLEND);
    }

    const { program, uniforms: u } = this._composite;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(program);
    gl.uniform1i(u.uScene, UNITS.uMap);
    gl.uniform1i(u.uBloom, UNITS.uNormalMap);
    this._bind(UNITS.uMap, t.color);
    this._bind(UNITS.uNormalMap, t.bloom[0]?.texture ?? null);
    gl.uniform4f(u.uGrade, env.exposure, t.bloom.length ? strength : 0, env.vignette, 0);
    this._fullscreen();
    // Leave nothing bound that the next frame will render into.
    this._bind(UNITS.uMap, null);
    this._bind(UNITS.uNormalMap, null);
  }

  _blur({ uniforms }, source, target) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
    gl.viewport(0, 0, target.width, target.height);
    this._bind(UNITS.uMap, source.texture);
    gl.uniform2f(uniforms.uTexel, 1 / source.width, 1 / source.height);
    this._fullscreen();
  }

  _fullscreen() {
    this.gl.bindVertexArray(this._emptyVao);
    this.gl.drawArrays(this.gl.TRIANGLES, 0, 3);
    this.stats.drawCalls++;
  }

  // ---- GPU resources ----

  _geometry(g) {
    let mesh = this._geometries.get(g);
    if (mesh?.version === g.version) return mesh;
    const gl = this.gl;
    if (mesh) this._freeMesh(mesh);
    mesh = { version: g.version, vao: gl.createVertexArray(), buffers: [], count: g.indices ? g.indices.length : g.vertexCount };
    gl.bindVertexArray(mesh.vao);
    const attribute = (location, data, size) => {
      if (!data) return;
      const buffer = gl.createBuffer();
      mesh.buffers.push(buffer);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(location);
      if (data instanceof Uint16Array) gl.vertexAttribIPointer(location, size, gl.UNSIGNED_SHORT, 0, 0);
      else gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
    };
    attribute(0, g.positions, 3);
    attribute(1, g.normals, 3);
    attribute(2, g.uvs, 2);
    attribute(3, g.colors, 4);
    attribute(4, g.joints, 4);
    attribute(5, g.weights, 4);
    for (let i = 6; i <= 10; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribDivisor(i, 1);
    }
    if (g.indices) {
      const buffer = gl.createBuffer();
      mesh.buffers.push(buffer);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.indices, gl.STATIC_DRAW);
      mesh.indexType = g.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT;
    }
    gl.bindVertexArray(null);
    this._geometries.set(g, mesh);
    return mesh;
  }

  _freeMesh(mesh) {
    for (const b of mesh.buffers) this.gl.deleteBuffer(b);
    this.gl.deleteVertexArray(mesh.vao);
  }

  /** Frees the GPU copy of a geometry or texture now, rather than when it is garbage collected. */
  release(resource) {
    const mesh = this._geometries.get(resource), texture = this._textures.get(resource);
    if (mesh) { this._freeMesh(mesh); this._geometries.delete(resource); }
    if (texture) { this.gl.deleteTexture(texture.handle); this._textures.delete(resource); }
  }

  _texture(t) {
    let entry = this._textures.get(t);
    if (entry?.version === t.version) return entry.handle;
    const gl = this.gl;
    entry ??= { handle: gl.createTexture() };
    entry.version = t.version;
    this._textures.set(t, entry);
    this._bind(UNITS.uMap, entry.handle);
    const { source } = t, format = t.srgb ? gl.SRGB8_ALPHA8 : gl.RGBA8;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, t.flipY);
    if (source.data) {
      const bytes = source.data instanceof Uint8ClampedArray ? new Uint8Array(source.data.buffer, source.data.byteOffset, source.data.length) : source.data;
      gl.texImage2D(gl.TEXTURE_2D, 0, format, source.width, source.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, format, gl.RGBA, gl.UNSIGNED_BYTE, source);
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    const nearest = t.filter === 'nearest', wrap = t.wrap === 'clamp' ? gl.CLAMP_TO_EDGE : gl.REPEAT;
    if (t.mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, nearest ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, t.mipmaps ? (nearest ? gl.NEAREST_MIPMAP_LINEAR : gl.LINEAR_MIPMAP_LINEAR) : nearest ? gl.NEAREST : gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
    if (this._aniso && t.mipmaps && !nearest) {
      const max = gl.getParameter(this._aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
      gl.texParameterf(gl.TEXTURE_2D, this._aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(max, this.settings.anisotropy));
    }
    return entry.handle;
  }

  _bindSkin(skin) {
    const gl = this.gl;
    let entry = this._skins.get(skin);
    if (!entry) {
      gl.activeTexture(gl.TEXTURE0 + UNITS.uJoints);
      entry = { texture: createTexture2D(gl, gl.RGBA32F, 4, skin.joints.length, gl.NEAREST), frame: -1 };
      this._skins.set(skin, entry);
    }
    this._bind(UNITS.uJoints, entry.texture);
    if (entry.frame !== this._frame) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 4, skin.joints.length, gl.RGBA, gl.FLOAT, skin.matrices);
      entry.frame = this._frame;
    }
  }

  _materialFlags(m) {
    return (m.map ? FLAG.MAP : 0) | (m.normalMap ? FLAG.NORMAL : 0) | (m.ormMap ? FLAG.ORM : 0) |
      (m.emissiveMap ? FLAG.EMISSIVE : 0) | (m.alphaTest > 0 ? FLAG.ALPHA_TEST : 0) | (m.matte ? FLAG.MATTE : 0);
  }

  _program(material, flags) {
    let info = this._materials.get(material);
    if (!info || info.surface !== material.surface || info.vertex !== material.vertex) {
      info = { surface: material.surface, vertex: material.vertex, programs: new Map() };
      const names = Object.keys(material.uniforms);
      info.samplers = names.filter((n) => material.uniforms[n] instanceof Texture);
      info.declarations = names.map((n) => `uniform ${glslType(n, material.uniforms[n])} ${n};`).join('\n');
      this._materials.set(material, info);
    }
    const cached = info.programs.get(flags);
    if (cached) return cached;

    // Materials with the same code share a program, even when their values differ.
    const depth = (flags & FLAG.DEPTH) !== 0, surface = depth ? '' : info.surface;
    const key = [flags, info.declarations, surface, info.vertex].join('\u0001');
    let program = this._programs.get(key);
    if (!program) {
      program = this._buildProgram(flags, depth, info, surface);
      this._programs.set(key, program);
    }
    info.programs.set(flags, program);
    return program;
  }

  _buildProgram(flags, depth, info, surface) {
    let defines = '';
    for (const [bit, name] of Object.entries(DEFINES)) if (flags & Number(bit)) defines += `#define ${name}\n`;
    const build = (surfaceCode, vertexCode, instead) => {
      const d = defines + (surfaceCode ? '#define CUSTOM_SURFACE\n' : '') + (vertexCode ? '#define DISPLACED\n' : '');
      const chunks = { uniforms: info.declarations, surface: surfaceCode, vertex: vertexCode };
      return createProgram(this.gl, S.meshVertex(d, chunks), depth ? S.depthFragment(d) : S.litFragment(d, chunks), info.samplers, instead);
    };
    if (!surface && !info.vertex) return build('', '');
    // A typo in custom shader code shouldn't stop the game: report it and draw bright pink instead.
    return build(surface, info.vertex, (error) => {
      console.error(error.message);
      return build(depth ? '' : 's.albedo = vec3(0.0); s.emissive = vec3(1.0, 0.0, 0.6);', '');
    });
  }

  _setCustomUniforms(material, u, samplers) {
    const gl = this.gl;
    for (const name in material.uniforms) {
      const location = u[name], v = material.uniforms[name];
      if (!location) continue;
      if (typeof v === 'number') gl.uniform1f(location, v);
      else if (v instanceof Texture) this._bind(S.FIRST_CUSTOM_UNIT + samplers.indexOf(name), this._texture(v));
      else if (v.length === 2) gl.uniform2fv(location, v);
      else if (v.length === 3) gl.uniform3fv(location, v);
      else gl.uniform4fv(location, v);
    }
  }
}

const IDENTITY = new Mat4().m;

/** Largest scale along any axis of the matrix that starts at `o`. */
const maxScale = (m, o) => Math.sqrt(Math.max(
  m[o] ** 2 + m[o + 1] ** 2 + m[o + 2] ** 2, m[o + 4] ** 2 + m[o + 5] ** 2 + m[o + 6] ** 2, m[o + 8] ** 2 + m[o + 9] ** 2 + m[o + 10] ** 2,
));

/** Whether a sphere can cast a shadow into a cascade. Anything between it and the sun counts. */
function inCascade(c, x, y, z, radius) {
  return Math.abs(x * c.x.x + y * c.x.y + z * c.x.z - c.cx) < c.r + radius &&
    Math.abs(x * c.y.x + y * c.y.y + z * c.y.z - c.cy) < c.r + radius &&
    x * c.z.x + y * c.z.y + z * c.z.z - c.cz > -c.r - radius;
}

function glslType(name, v) {
  if (typeof v === 'number') return 'float';
  if (v instanceof Texture) return 'sampler2D';
  if (v?.length >= 2 && v.length <= 4) return `vec${v.length}`;
  throw new Error(`Uniform "${name}" must be a number, an array of 2 to 4 numbers, or a Texture`);
}

/** Objects drawn by one call: the same geometry, material and state. */
class Batch {
  constructor(key, r) {
    this.key = key;
    this.geometry = r.geometry;
    this.material = r.material;
    this.skin = r.skin;
    this.receiveShadow = r.receiveShadow;
    this.flipped = isMirrored(r);
    this.first = 0;
    this.count = 0;
    this.items = [r];
  }
}

/** Collects batches, reusing last frame's objects to avoid creating garbage. */
class BatchList {
  constructor() {
    this.byKey = new Map();
    this.active = [];
  }
  reset() {
    for (const [key, b] of this.byKey) {
      if (b.items.length) b.items.length = 0;
      else this.byKey.delete(key); // Unused for a whole frame.
    }
    this.active.length = 0;
  }
  add(r) {
    const key = batchKey(r);
    const batch = this.byKey.get(key);
    if (!batch) {
      const made = new Batch(key, r);
      this.byKey.set(key, made);
      this.active.push(made);
    } else {
      if (!batch.items.length) this.active.push(batch);
      batch.items.push(r);
    }
  }
}

let nextSkinId = 1;
const batchKey = (r) => {
  // Every skinned mesh has its own pose, so it gets a batch to itself.
  if (r.skin) return `s${(r._skinBatchId ??= nextSkinId++)}:${r.geometry.id}:${r.material.id}`;
  return (r.geometry.id * 2 ** 24 + r.material.id) * 4 + (r.receiveShadow ? 1 : 0) + (isMirrored(r) ? 2 : 0);
};

const nearCamera = new Mat4(), nearCameraInverse = new Mat4(), lightFloats = new Float32Array(16);

/** A negative scale turns triangles inside out, so they need the opposite winding. */
function isMirrored(r) {
  if (r.skin) return false;
  const m = r.entity.worldMatrix.m;
  return m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]) < 0;
}
