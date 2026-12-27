import { Component } from './component.js';
import { Entity } from './entity.js';
import { PhysicsWorld } from '../physics/world.js';
import { pullEntities, pushEntities, dispatchContacts } from '../physics/rigidbody.js';
import { Environment } from '../graphics/environment.js';
import { clamp, Ease } from '../math/util.js';

const UPDATE_HOOKS = ['onFixedUpdate', 'onUpdate', 'onLateUpdate'];
const EMPTY = new Set();

/**
 * Holds entities and advances them. A scene has no dependency on the GPU or the DOM,
 * so game logic and physics can run headless (see tests/).
 */
export class Scene {
  constructor({ gravity, fixedStep = 1 / 60, maxSubSteps = 5, environment, drawn = true } = {}) {
    /** Set by Engine.setScene. */
    this.engine = null;
    /** @type {Entity[]} */
    this.roots = [];
    this.physics = new PhysicsWorld({ gravity });
    this.environment = new Environment(environment);
    this.fixedStep = fixedStep;
    this.maxSubSteps = maxSubSteps;
    /** False saves the work that only drawing needs, for a scene that nobody will look at. */
    this.drawn = drawn;
    this.timeScale = 1;
    this.time = 0;
    /** The camera to render from; the first one added if you don't choose. */
    this.camera = null;

    this._accumulator = 0;
    this._byClass = new Map();
    this._hooks = Object.fromEntries(UPDATE_HOOKS.map((h) => [h, new Set()]));
    this._startQueue = [];
    this._destroyQueue = [];
    this._timers = [];
  }

  /**
   * Creates an entity in this scene.
   * @param {{name?: string, position?: any, rotation?: any, scale?: any, tags?: string[], parent?: Entity, components?: Component[]}} [options]
   */
  create(options = {}) {
    const entity = new Entity(options);
    for (const c of options.components ?? []) entity.add(c);
    return this.add(entity, options.parent);
  }

  /** Adds an existing entity, with its children, to the scene. */
  add(entity, parent = null) {
    if (parent) {
      entity.setParent(parent);
    } else if (!entity.scene) {
      this.roots.push(entity);
      this._enter(entity);
    }
    return entity;
  }

  find(name) {
    for (const r of this.roots) {
      const hit = r.find(name);
      if (hit) return hit;
    }
    return null;
  }

  findByTag(tag) {
    const out = [];
    for (const r of this.roots) r.traverse((e) => { if (e.tags.has(tag)) out.push(e); });
    return out;
  }

  /** Every attached component of a class, including its subclasses. */
  query(Class) { return this._byClass.get(Class) ?? EMPTY; }

  /** Runs `fn` after `seconds` of scene time. Returns a function that cancels it. */
  after(seconds, fn) {
    const timer = { t: 0, duration: seconds, onDone: fn };
    this._timers.push(timer);
    return () => { timer.cancelled = true; };
  }

  /** Calls `fn(progress)` every frame as progress goes from 0 to 1, then `onDone`. */
  tween(duration, fn, { ease = Ease.outCubic, onDone } = {}) {
    const timer = { t: 0, duration, fn, ease, onDone };
    this._timers.push(timer);
    return () => { timer.cancelled = true; };
  }

  /** Advances by a frame's worth of time: fixed steps first, then the per-frame hooks. */
  advance(frameDt) {
    const dt = frameDt * this.timeScale;
    this._accumulator += dt;
    let steps = Math.floor(this._accumulator / this.fixedStep + 1e-9);
    if (steps > this.maxSubSteps) {
      // Too far behind to catch up: drop the time instead of spiralling.
      steps = this.maxSubSteps;
      this._accumulator = steps * this.fixedStep;
    }
    // Scripts see exact physics poses during fixed steps; smoothed ones are for rendering only.
    pullEntities(this.physics);
    if (steps > 0) pushEntities(this.physics, 1);
    for (let i = 0; i < steps; i++) this.fixedUpdate(this.fixedStep);
    this._accumulator = Math.max(0, this._accumulator - steps * this.fixedStep);
    pushEntities(this.physics, clamp(this._accumulator / this.fixedStep, 0, 1));
    this.update(dt);
  }

  /** One fixed step: scripts, then physics, then collision events. */
  fixedUpdate(dt) {
    this._runHook('onFixedUpdate', dt);
    pullEntities(this.physics);
    this.physics.step(dt);
    pushEntities(this.physics, 1);
    dispatchContacts(this.physics);
    this._flushDestroyed();
  }

  update(dt) {
    this.time += dt;
    this._runTimers(dt);
    this._runHook('onUpdate', dt);
    this._runHook('onLateUpdate', dt);
    this._flushDestroyed();
    if (this.drawn) for (const r of this.roots) r.updateWorldMatrix();
  }

  /** Destroys everything in the scene. */
  clear() {
    for (const r of [...this.roots]) r.destroy();
    this._flushDestroyed();
    this._timers.length = 0;
  }

  _runHook(name, dt) {
    this._runStarts();
    for (const c of this._hooks[name]) {
      if (c._started && c.enabled && c.entity.isActive) c[name](dt);
    }
  }

  _runStarts() {
    // onStart may add more components, so keep going until the queue is empty.
    for (let i = 0; i < this._startQueue.length; i++) {
      const c = this._startQueue[i];
      if (c._started || !c.entity || c.entity.destroyed) continue;
      c._started = true;
      c.onStart();
    }
    this._startQueue.length = 0;
  }

  _runTimers(dt) {
    if (!this._timers.length) return;
    const running = this._timers;
    this._timers = [];
    for (const timer of running) {
      if (timer.cancelled) continue;
      timer.t += dt;
      const p = timer.duration > 0 ? Math.min(timer.t / timer.duration, 1) : 1;
      timer.fn?.(timer.ease(p));
      if (p >= 1) timer.onDone?.();
      else this._timers.push(timer);
    }
  }

  _enter(entity) {
    entity.traverse((e) => {
      e.scene = this;
      for (const c of e.components) this._register(c);
    });
  }

  _register(component) {
    if (component._registered) return;
    component._registered = true;
    for (let C = component.constructor; C && C !== Component; C = Object.getPrototypeOf(C)) {
      if (!this._byClass.has(C)) this._byClass.set(C, new Set());
      this._byClass.get(C).add(component);
    }
    for (const hook of UPDATE_HOOKS) {
      if (component[hook] !== Component.prototype[hook]) this._hooks[hook].add(component);
    }
    component.onAttach();
    this._startQueue.push(component);
  }

  _unregister(component) {
    if (!component._registered) return;
    component._registered = false;
    component.onDetach();
    for (let C = component.constructor; C && C !== Component; C = Object.getPrototypeOf(C)) this._byClass.get(C)?.delete(component);
    for (const hook of UPDATE_HOOKS) this._hooks[hook].delete(component);
  }

  _flushDestroyed() {
    for (let i = 0; i < this._destroyQueue.length; i++) {
      const entity = this._destroyQueue[i];
      if (!entity.scene) continue;
      entity.traverse((e) => {
        e.destroyed = true;
        for (const c of e.components) {
          this._unregister(c);
          c.entity = null;
        }
        e.components.length = 0;
        e.scene = null;
      });
      const siblings = entity.parent ? entity.parent.children : this.roots;
      const at = siblings.indexOf(entity);
      if (at >= 0) siblings.splice(at, 1);
      entity.parent = null;
    }
    this._destroyQueue.length = 0;
  }
}
