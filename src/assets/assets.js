import { Texture } from '../graphics/material.js';
import { loadGltf } from './gltf.js';

/** Loads files and remembers them, so asking for the same URL twice costs nothing. */
export class Assets {
  constructor(audio = null) {
    this.audio = audio;
    this._cache = new Map();
    this.loaded = 0;
    this.requested = 0;
    /** Called as `onProgress(loaded, requested)`, for loading screens. */
    this.onProgress = null;
  }

  /** @returns {Promise<Texture>} See Texture for the options. */
  texture(url, options = {}) {
    return this._load(`texture:${url}:${JSON.stringify(options)}`, async () => {
      const bitmap = await createImageBitmap(await (await get(url)).blob(), {
        imageOrientation: options.flipY === false ? 'none' : 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none',
      });
      return new Texture(bitmap, { ...options, flipY: false });
    });
  }

  /** Loads a `.glb` or `.gltf` file. Place it with `model.instantiate(scene)`. */
  model(url) { return this._load(`model:${url}`, () => loadGltf(url)); }

  sound(url) { return this._load(`sound:${url}`, () => this.audio.load(url)); }

  json(url) { return this._load(`json:${url}`, async () => (await get(url)).json()); }

  _load(key, start) {
    if (!this._cache.has(key)) {
      this.requested++;
      const promise = start().then((asset) => {
        this.loaded++;
        this.onProgress?.(this.loaded, this.requested);
        return asset;
      });
      // Forget failures, so a later attempt can succeed.
      promise.catch(() => { this._cache.delete(key); this.requested--; });
      this._cache.set(key, promise);
    }
    return this._cache.get(key);
  }
}

async function get(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load ${url}: ${response.status} ${response.statusText}`);
  return response;
}
