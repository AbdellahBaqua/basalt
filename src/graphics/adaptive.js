const WINDOW = 40;
const SLOW = 1 / 50;
const FAST = 1 / 57;

/**
 * Keeps the frame rate up by lowering the render resolution when the GPU falls behind,
 * and raises it again when there is room. If fewer pixels don't help, the slowdown has another
 * cause, such as heavy scripts or a 30 Hz screen, so it restores the resolution and waits.
 */
export class AdaptiveResolution {
  constructor(renderer, { min = 0.55, max = renderer.renderScale } = {}) {
    this.renderer = renderer;
    this.min = Math.min(min, max);
    this.max = max;
    this._times = [];
    this._clock = 0;
    this._holdUntil = 0;
    this._holdFor = 20;
    this._raiseAfter = 4;
    this._calmSince = null;
    this._raised = null;
    this._trial = null;
  }

  /** Call once per frame with the real time since the previous one. */
  update(seconds) {
    if (seconds <= 0 || seconds > 0.25) {
      // The tab was hidden or something stalled: that says nothing about the GPU.
      this._times.length = 0;
      return;
    }
    this._clock += seconds;
    this._times.push(seconds);
    if (this._times.length < WINDOW) return;
    // The median ignores the odd hitch from loading or garbage collection.
    const typical = this._times.sort((a, b) => a - b)[WINDOW >> 1];
    this._times.length = 0;
    this._decide(typical);
  }

  _decide(typical) {
    const r = this.renderer, now = this._clock;
    if (this._trial) {
      const { before, scale } = this._trial;
      if (typical > before * 0.95) {
        // Frames wait for the screen's next refresh, so a small gain can be invisible.
        // Only the lowest resolution can tell that pixels are not the problem.
        if (r.renderScale > this.min) {
          this._lower();
        } else {
          this._trial = null;
          r.renderScale = scale;
          this._holdUntil = now + this._holdFor;
          this._holdFor = Math.min(600, this._holdFor * 2);
        }
        return;
      }
      this._trial = null;
    }
    if (now < this._holdUntil) return;
    if (typical > SLOW) {
      this._calmSince = null;
      if (this._raised && now - this._raised.at < 3) {
        // The last raise was too much: undo it, and be slower to try the next one.
        r.renderScale = this._raised.from;
        this._raised = null;
        this._raiseAfter = Math.min(60, this._raiseAfter * 2);
      } else if (r.renderScale > this.min) {
        this._trial = { before: typical, scale: r.renderScale };
        this._lower();
      }
    } else if (typical < FAST && r.renderScale < this.max) {
      this._calmSince ??= now;
      if (now - this._calmSince < this._raiseAfter) return;
      this._raised = { from: r.renderScale, at: now };
      r.renderScale = Math.min(this.max, r.renderScale / 0.93);
      this._calmSince = null;
    } else {
      this._calmSince = null;
    }
  }

  _lower() {
    this.renderer.renderScale = Math.max(this.min, this.renderer.renderScale * 0.8);
  }
}
