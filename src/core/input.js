import { clamp } from '../math/util.js';

const DEAD_ZONE = 0.15;
/** Faster than any hand moves a mouse, in pixels per second. */
const MAX_MOUSE_SPEED = 14000;

const DEFAULT_ACTIONS = {
  jump: ['Space', 'Pad0'],
  fire: ['Mouse0', 'Pad7'],
  sprint: ['ShiftLeft', 'ShiftRight', 'Pad10'],
};

const DEFAULT_AXES = {
  moveX: { negative: ['KeyA', 'ArrowLeft'], positive: ['KeyD', 'ArrowRight'], pad: 0 },
  moveY: { negative: ['KeyS', 'ArrowDown'], positive: ['KeyW', 'ArrowUp'], pad: 1, invertPad: true },
  lookX: { negative: [], positive: [], pad: 2 },
  lookY: { negative: [], positive: [], pad: 3 },
};

/**
 * Keyboard, mouse, gamepad and on-screen controls behind one interface.
 * Buttons use `KeyboardEvent.code` names, plus `Mouse0..4` and `Pad0..16`.
 */
export class Input {
  constructor(element) {
    this.element = element;
    this.actions = structuredClone(DEFAULT_ACTIONS);
    this.axes = structuredClone(DEFAULT_AXES);
    /** Position over the element, movement since the last frame, and whether the cursor is over the page at all. */
    this.mouse = { x: 0, y: 0, dx: 0, dy: 0, wheel: 0, inside: false };
    /** Extra axis values from on-screen controls, added to the physical ones. */
    this.virtual = {};
    /** When true, all input reads as idle: for menus. */
    this.suspended = false;

    this._down = new Set();
    this._pressed = new Set();
    this._released = new Set();
    this._padAxes = [];
    this._lastMove = 0;
    this._skipMove = false;
    this._abort = new AbortController();
    this._listen();
  }

  /** Accepts an action name such as `jump` or a raw button code. */
  isDown(name) { return !this.suspended && this._codes(name).some((c) => this._down.has(c)); }
  /** True only on the frame the button went down. Read it in onUpdate, not onFixedUpdate. */
  wasPressed(name) { return !this.suspended && this._codes(name).some((c) => this._pressed.has(c)); }
  wasReleased(name) { return !this.suspended && this._codes(name).some((c) => this._released.has(c)); }

  /** Combined value of an axis, from -1 to 1. */
  axis(name) {
    if (this.suspended) return 0;
    const a = this.axes[name];
    let v = this.virtual[name] ?? 0;
    if (a) {
      if (a.negative.some((c) => this._down.has(c))) v -= 1;
      if (a.positive.some((c) => this._down.has(c))) v += 1;
      const pad = this._padAxes[a.pad] ?? 0;
      if (Math.abs(pad) > DEAD_ZONE) {
        const scaled = (Math.sign(pad) * (Math.abs(pad) - DEAD_ZONE)) / (1 - DEAD_ZONE);
        v += a.invertPad ? -scaled : scaled;
      }
    }
    return clamp(v, -1, 1);
  }

  /** Presses or releases a button from code, for on-screen buttons and tests. */
  setButton(code, down) {
    if (down && !this._down.has(code)) {
      this._down.add(code);
      this._pressed.add(code);
    } else if (!down && this._down.delete(code)) {
      this._released.add(code);
    }
  }

  get pointerLocked() { return document.pointerLockElement === this.element; }

  /**
   * Hides the cursor and captures the mouse. Call it from a click or key handler; browsers refuse it otherwise.
   * Resolves to whether the mouse was captured.
   */
  async lockPointer() {
    // After Escape, Chrome refuses for a little over a second, so one try is not enough.
    for (const wait of [0, 700, 800]) {
      if (wait) await new Promise((done) => setTimeout(done, wait));
      if (this.pointerLocked) return true;
      if (wait && this.suspended) return false;
      // Raw movement is steadier, and avoids false jumps on Windows. Not every system has it.
      if (await this._requestLock({ unadjustedMovement: true }) || await this._requestLock()) return true;
    }
    return false;
  }

  async _requestLock(options) {
    try {
      await this.element.requestPointerLock(options);
      // Older browsers return nothing to wait for, and report through an event instead.
      if (!this.pointerLocked) await new Promise((done) => setTimeout(done, 60));
      return this.pointerLocked;
    } catch {
      return false;
    }
  }

  unlockPointer() { if (this.pointerLocked) document.exitPointerLock(); }

  /** Called by the engine before each frame. */
  poll() {
    const pad = [...(navigator.getGamepads?.() ?? [])].find((p) => p?.connected);
    this._padAxes = pad ? pad.axes : [];
    pad?.buttons.forEach((b, i) => this.setButton(`Pad${i}`, b.pressed));
  }

  /** Called by the engine after each frame. */
  endFrame() {
    this._pressed.clear();
    this._released.clear();
    this.mouse.dx = this.mouse.dy = this.mouse.wheel = 0;
  }

  dispose() { this._abort.abort(); }

  _codes(name) { return this.actions[name] ?? [name]; }

  _releaseAll() { for (const code of [...this._down]) this.setButton(code, false); }

  _listen() {
    const opts = { signal: this._abort.signal };
    addEventListener('keydown', (e) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (SCROLL_KEYS.has(e.code) && !isControl(e.target)) e.preventDefault();
      this.setButton(e.code, true);
    }, opts);
    addEventListener('keyup', (e) => this.setButton(e.code, false), opts);
    // Without this, keys held while switching windows would stay stuck down.
    addEventListener('blur', () => this._releaseAll(), opts);
    document.addEventListener('visibilitychange', () => { if (document.hidden) this._releaseAll(); }, opts);

    const el = this.element;
    el.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'touch') this.setButton(`Mouse${e.button}`, true);
    }, opts);
    addEventListener('pointerup', (e) => {
      if (e.pointerType !== 'touch') this.setButton(`Mouse${e.button}`, false);
    }, opts);
    addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch') return;
      // With one button held, browsers report the others as moves, not as pointerdown and pointerup.
      if (e.button >= 0) {
        const down = (e.buttons & BUTTON_BITS[e.button]) !== 0;
        if (!down || e.target === el || this.pointerLocked) this.setButton(`Mouse${e.button}`, down);
      }
      this.mouse.inside = true;
      const r = el.getBoundingClientRect();
      this.mouse.x = e.clientX - r.left;
      this.mouse.y = e.clientY - r.top;
      // Chrome on Windows now and then reports a jump of half a screen while the mouse is captured.
      const seconds = clamp((e.timeStamp - this._lastMove) / 1000, 0.008, 0.05);
      this._lastMove = e.timeStamp;
      const jump = Math.hypot(e.movementX, e.movementY) > MAX_MOUSE_SPEED * seconds;
      if (jump || this._skipMove) { this._skipMove = false; return; }
      this.mouse.dx += e.movementX;
      this.mouse.dy += e.movementY;
    }, opts);
    // The first movement after a capture counts from wherever the cursor was.
    document.addEventListener('pointerlockchange', () => { this._skipMove = true; }, opts);
    document.documentElement.addEventListener('pointerleave', () => { this.mouse.inside = false; }, opts);
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      this.mouse.wheel += e.deltaY;
    }, { ...opts, passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault(), opts);
  }
}

/** Where each button number sits in `PointerEvent.buttons`. */
const BUTTON_BITS = [1, 4, 2, 8, 16];
const SCROLL_KEYS = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const isTyping = (t) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
const isControl = (t) => t instanceof HTMLElement && /^(BUTTON|A|SUMMARY)$/.test(t.tagName);
