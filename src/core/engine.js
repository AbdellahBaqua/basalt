import { Renderer } from '../graphics/renderer.js';
import { AdaptiveResolution } from '../graphics/adaptive.js';
import { Input } from './input.js';
import { AudioSystem } from '../audio/audio.js';
import { Assets } from '../assets/assets.js';

/**
 * Ties the pieces to a canvas and runs the main loop.
 *
 *   const engine = new Engine({ canvas });
 *   engine.setScene(scene);
 *   engine.start();
 */
export class Engine {
  /**
   * @param {{canvas: HTMLCanvasElement, renderer?: object, adaptiveResolution?: boolean}} options
   * `renderer` is passed to Renderer. `adaptiveResolution` lowers the render resolution when the GPU can't keep up.
   */
  constructor({ canvas, renderer = {}, adaptiveResolution = true }) {
    this.canvas = canvas;
    this.renderer = new Renderer(canvas, renderer);
    this.adaptive = adaptiveResolution ? new AdaptiveResolution(this.renderer) : null;
    this.input = new Input(canvas);
    this.audio = new AudioSystem();
    this.assets = new Assets(this.audio);
    this.scene = null;
    this.paused = false;
    /** Smoothed frames per second. */
    this.fps = 60;
    /** CPU milliseconds spent on the last frame, simulation and draw submission together. */
    this.cpuMs = 0;
    /** Called once per frame after rendering, for HUD updates. */
    this.onFrame = null;

    this._raf = 0;
    this._last = 0;
    this._loop = (now) => this._frame(now);
  }

  setScene(scene) {
    if (this.scene) this.scene.engine = null;
    this.scene = scene;
    scene.engine = this;
    return scene;
  }

  start() {
    if (this._raf) return;
    this._last = performance.now();
    this._raf = requestAnimationFrame(this._loop);
  }

  stop() {
    cancelAnimationFrame(this._raf);
    this._raf = 0;
  }

  dispose() {
    this.stop();
    this.input.dispose();
    this.audio.dispose();
  }

  _frame(now) {
    this._raf = requestAnimationFrame(this._loop);
    const real = Math.max(0, (now - this._last) / 1000);
    this._last = now;
    // Cap long gaps, such as returning from another tab, so nothing teleports.
    this.step(Math.min(real, 0.1));
    if (real > 0 && real < 0.5) this.fps += (1 / real - this.fps) * 0.05;
    this.adaptive?.update(real);
  }

  /** Runs one frame by hand. The loop calls this; tools can too. */
  step(dt) {
    const t0 = performance.now();
    this.input.poll();
    const scene = this.scene;
    if (scene) {
      if (!this.paused) scene.advance(dt);
      if (scene.camera) {
        this.audio.setListener(scene.camera.entity);
        this.renderer.render(scene, scene.camera);
      }
    }
    this.onFrame?.(dt);
    this.input.endFrame();
    this.cpuMs += (performance.now() - t0 - this.cpuMs) * 0.1;
  }
}
