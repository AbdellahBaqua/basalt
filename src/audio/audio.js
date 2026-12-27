import { Vec3 } from '../math/vec3.js';
import { clamp } from '../math/util.js';

/**
 * Sound playback with 3D positioning, plus small synthesized effects that need no files.
 * Browsers keep audio off until the player clicks or presses a key; sounds asked for before then are skipped.
 */
export class AudioSystem {
  constructor() {
    this.context = null;
    this._volume = 0.8;
    this._muted = false;
    this._abort = new AbortController();
    if (typeof AudioContext === 'undefined') return;
    const unlock = () => {
      this._ensureContext();
      if (this.context.state === 'suspended') this.context.resume().catch(() => {});
    };
    for (const type of ['pointerdown', 'keydown', 'touchend']) addEventListener(type, unlock, { signal: this._abort.signal });
    // Silence the game while its tab is in the background.
    document.addEventListener('visibilitychange', () => {
      if (!this.context) return;
      (document.hidden ? this.context.suspend() : this.context.resume()).catch(() => {});
    }, { signal: this._abort.signal });
  }

  get ready() { return this.context?.state === 'running'; }

  get volume() { return this._volume; }
  set volume(v) { this._volume = clamp(v, 0, 1); this._applyVolume(); }
  get muted() { return this._muted; }
  set muted(v) { this._muted = v; this._applyVolume(); }

  /** Decodes an audio file. */
  async load(url) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not load ${url}: ${response.status}`);
    this._ensureContext();
    return this.context.decodeAudioData(await response.arrayBuffer());
  }

  /**
   * Plays a decoded sound. With a `position` it is placed in the world.
   * Returns a handle with `stop()`, `volume` and `rate`, or null if audio is still locked.
   */
  play(buffer, { volume = 1, rate = 1, loop = false, position = null, range = 40 } = {}) {
    if (!this.ready) return null;
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    source.playbackRate.value = rate;
    const gain = this._output(volume, position, range);
    source.connect(gain);
    source.start();
    return {
      stop: () => source.stop(),
      set volume(v) { gain.gain.setTargetAtTime(v, gain.context.currentTime, 0.02); },
      set rate(v) { source.playbackRate.setTargetAtTime(v, gain.context.currentTime, 0.02); },
    };
  }

  /** Plays a short pitched sound that can glide from `frequency` to `to`. */
  tone({ type = 'sine', frequency = 440, to = frequency, duration = 0.2, attack = 0.005, volume = 0.3, delay = 0, position = null } = {}) {
    if (!this.ready) return;
    const start = this.context.currentTime + delay, osc = this.context.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(frequency, start);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, to), start + duration);
    osc.connect(this._envelope(start, attack, duration, volume, position));
    osc.start(start);
    osc.stop(start + duration + 0.05);
  }

  /** Plays a burst of filtered noise: thuds, whooshes and clicks. */
  noise({ frequency = 800, to = frequency, q = 0.8, filter = 'lowpass', duration = 0.2, attack = 0.003, volume = 0.3, delay = 0, position = null } = {}) {
    if (!this.ready) return;
    const start = this.context.currentTime + delay, source = this.context.createBufferSource();
    source.buffer = this._noiseBuffer();
    const biquad = this._filter(filter, frequency, q);
    biquad.frequency.setValueAtTime(frequency, start);
    biquad.frequency.exponentialRampToValueAtTime(Math.max(10, to), start + duration);
    source.connect(biquad).connect(this._envelope(start, attack, duration, volume, position));
    source.start(start, Math.random());
    source.stop(start + duration + 0.05);
  }

  /** Starts endless filtered noise for wind or rolling. Returns `{ set({ volume, frequency }), stop() }`, or null while locked. */
  noiseLoop({ frequency = 400, q = 0.7, filter = 'lowpass' } = {}) {
    if (!this.ready) return null;
    const source = this.context.createBufferSource();
    source.buffer = this._noiseBuffer();
    source.loop = true;
    const biquad = this._filter(filter, frequency, q), gain = this._output(0, null);
    source.connect(biquad).connect(gain);
    source.start();
    return {
      set: ({ volume, frequency: f }) => {
        const t = this.context.currentTime;
        if (volume !== undefined) gain.gain.setTargetAtTime(volume, t, 0.05);
        if (f !== undefined) biquad.frequency.setTargetAtTime(f, t, 0.05);
      },
      stop: () => source.stop(),
    };
  }

  /** Moves the ears to an entity; the engine does this with the active camera. */
  setListener(entity) {
    if (!this.ready) return;
    const l = this.context.listener, p = entity.getWorldPosition(pos), f = entity.forward(fwd), u = entity.up(up);
    if (l.positionX) {
      l.positionX.value = p.x; l.positionY.value = p.y; l.positionZ.value = p.z;
      l.forwardX.value = f.x; l.forwardY.value = f.y; l.forwardZ.value = f.z;
      l.upX.value = u.x; l.upY.value = u.y; l.upZ.value = u.z;
    } else {
      // Firefox only has the older methods.
      l.setPosition(p.x, p.y, p.z);
      l.setOrientation(f.x, f.y, f.z, u.x, u.y, u.z);
    }
  }

  dispose() {
    this._abort.abort();
    this.context?.close();
  }

  _ensureContext() {
    if (this.context) return;
    this.context = new AudioContext();
    this._master = this.context.createGain();
    // Keeps many sounds at once from clipping.
    this._master.connect(this.context.createDynamicsCompressor()).connect(this.context.destination);
    this._applyVolume();
  }

  _applyVolume() { if (this._master) this._master.gain.value = this._muted ? 0 : this._volume; }

  _output(volume, position, range = 40) {
    const gain = this.context.createGain();
    gain.gain.value = volume;
    if (!position) {
      gain.connect(this._master);
      return gain;
    }
    const panner = new PannerNode(this.context, {
      panningModel: 'equalpower', distanceModel: 'inverse', refDistance: 4, maxDistance: range,
      positionX: position.x, positionY: position.y, positionZ: position.z,
    });
    gain.connect(panner).connect(this._master);
    return gain;
  }

  _envelope(start, attack, duration, volume, position) {
    const node = this._output(0, position), g = node.gain;
    g.setValueAtTime(0.0001, start);
    g.exponentialRampToValueAtTime(Math.max(0.0002, volume), start + attack);
    g.exponentialRampToValueAtTime(0.0001, start + Math.max(duration, attack + 0.01));
    return node;
  }

  _filter(type, frequency, q) {
    const f = this.context.createBiquadFilter();
    f.type = type;
    f.frequency.value = frequency;
    f.Q.value = q;
    return f;
  }

  _noiseBuffer() {
    if (!this._noise) {
      const rate = this.context.sampleRate;
      this._noise = this.context.createBuffer(1, rate * 2, rate);
      const data = this._noise.getChannelData(0);
      for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
    }
    return this._noise;
  }
}

const pos = new Vec3();
const fwd = new Vec3();
const up = new Vec3();
