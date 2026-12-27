import { Vec3 } from '../math/vec3.js';
import { Quat } from '../math/quat.js';
import { Mat4 } from '../math/mat4.js';

const tmpMat = new Mat4();
const tmpQuat = new Quat();
const tmpScale = new Vec3();

/** A node in the scene: a transform, a place in the hierarchy, and a list of components. */
export class Entity {
  constructor({ name = 'Entity', position, rotation, scale, tags } = {}) {
    this.name = name;
    this.tags = new Set(tags);
    this.active = true;
    this.destroyed = false;
    /** @type {import('./scene.js').Scene} */
    this.scene = null;
    /** @type {Entity} */
    this.parent = null;
    /** @type {Entity[]} */
    this.children = [];
    /** @type {import('./component.js').Component[]} */
    this.components = [];

    this.position = Vec3.from(position);
    this.rotation = Quat.from(rotation);
    this.scale = Vec3.from(scale ?? 1);
    this.worldMatrix = new Mat4();
    /** Whether this entity and all its parents are active, as of the last transform update. */
    this.visible = true;
  }

  /** True if this entity and every ancestor is active. */
  get isActive() {
    for (let e = this; e; e = e.parent) if (!e.active) return false;
    return !this.destroyed;
  }

  /** Attaches a component and returns it. */
  add(component) {
    if (component.entity) throw new Error(`${component.constructor.name} is already attached to "${component.entity.name}"`);
    if (component._props) Object.assign(component, component._props);
    component._props = undefined;
    component.entity = this;
    this.components.push(component);
    this.scene?._register(component);
    return component;
  }

  /** Finds the first component that is an instance of `Class`, or null. */
  get(Class) {
    for (const c of this.components) if (c instanceof Class) return c;
    return null;
  }

  remove(component) {
    const i = this.components.indexOf(component);
    if (i < 0) return;
    this.components.splice(i, 1);
    this.scene?._unregister(component);
    component.entity = null;
  }

  /** Reparents without changing the local transform. Pass null to move to the top level. */
  setParent(parent) {
    for (let p = parent; p; p = p.parent) {
      if (p === this) throw new Error(`Cannot parent "${this.name}" to itself or its own descendant`);
    }
    const siblings = this.parent ? this.parent.children : this.scene?.roots;
    const i = siblings ? siblings.indexOf(this) : -1;
    if (i >= 0) siblings.splice(i, 1);
    this.parent = parent;
    if (parent) parent.children.push(this);
    else this.scene?.roots.push(this);
    if (parent?.scene && !this.scene) parent.scene._enter(this);
    return this;
  }

  /** Destroys the entity and its children at the end of the current step. */
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.scene?._destroyQueue.push(this);
  }

  /** Depth-first visit of this entity and its descendants. */
  traverse(fn) {
    fn(this);
    for (const c of this.children) c.traverse(fn);
  }

  find(name) {
    if (this.name === name) return this;
    for (const c of this.children) {
      const hit = c.find(name);
      if (hit) return hit;
    }
    return null;
  }

  /** Recomputes world matrices for this subtree. The scene does this each frame. */
  updateWorldMatrix(parentVisible = true) {
    this.visible = parentVisible && this.active && !this.destroyed;
    this.worldMatrix.compose(this.position, this.rotation, this.scale);
    if (this.parent) this.worldMatrix.multiplyMatrices(this.parent.worldMatrix, this.worldMatrix);
    for (const c of this.children) c.updateWorldMatrix(this.visible);
  }

  /** Recomputes ancestors and this entity only: use before reading world values mid-frame. */
  refreshWorldMatrix() {
    this.parent?.refreshWorldMatrix();
    this.worldMatrix.compose(this.position, this.rotation, this.scale);
    if (this.parent) this.worldMatrix.multiplyMatrices(this.parent.worldMatrix, this.worldMatrix);
    return this.worldMatrix;
  }

  getWorldPosition(out = new Vec3()) {
    if (!this.parent) return out.copy(this.position);
    const m = this.refreshWorldMatrix().m;
    return out.set(m[12], m[13], m[14]);
  }

  getWorldRotation(out = new Quat()) {
    out.copy(this.rotation);
    for (let p = this.parent; p; p = p.parent) out.premultiply(p.rotation);
    return out;
  }

  /** Sets the local transform so that the world pose matches. */
  setWorldPose(position, rotation) {
    if (!this.parent) {
      this.position.copy(position);
      this.rotation.copy(rotation);
      return;
    }
    this.position.copy(position).applyMat4(tmpMat.invertFrom(this.parent.refreshWorldMatrix()));
    this.rotation.copy(rotation).premultiply(this.parent.getWorldRotation(tmpQuat).invert());
  }

  /** World-space scale, ignoring any shear from rotated non-uniform parents. */
  getWorldScale(out = tmpScale) {
    const m = this.refreshWorldMatrix().m;
    return out.set(Math.hypot(m[0], m[1], m[2]), Math.hypot(m[4], m[5], m[6]), Math.hypot(m[8], m[9], m[10]));
  }

  /** Turns forward (-Z) toward a world-space point. */
  lookAt(target, up) {
    const from = this.getWorldPosition(new Vec3());
    const q = new Quat().setLookDirection(Vec3.from(target).sub(from), up);
    if (this.parent) q.premultiply(this.parent.getWorldRotation(tmpQuat).invert());
    this.rotation.copy(q);
    return this;
  }

  forward(out = new Vec3()) { return out.set(0, 0, -1).applyQuat(this.getWorldRotation(tmpQuat)); }
  right(out = new Vec3()) { return out.set(1, 0, 0).applyQuat(this.getWorldRotation(tmpQuat)); }
  up(out = new Vec3()) { return out.set(0, 1, 0).applyQuat(this.getWorldRotation(tmpQuat)); }
}
