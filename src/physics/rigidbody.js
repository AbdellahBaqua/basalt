import { Component } from '../core/component.js';
import { Vec3 } from '../math/vec3.js';
import { Quat } from '../math/quat.js';
import { Body } from './body.js';
import { BoxShape, SphereShape, CapsuleShape, TerrainShape } from './shapes.js';

/**
 * Gives an entity a physical body. Sizes are in world units: entity scale doesn't affect them.
 *
 *   entity.add(new RigidBody({ shape: Shapes.box([1, 2, 1]), mass: 5 }));
 *
 * You can still set `entity.position` directly. Dynamic and static bodies jump there;
 * kinematic ones sweep there and carry whatever is standing on them.
 */
export class RigidBody extends Component {
  /** Accepts every Body option, plus `shape` as shorthand for a single-item `shapes`. */
  constructor({ shape, shapes, ...options } = {}) {
    super();
    this.body = new Body({ ...options, shapes: shapes ?? (shape ? [shape] : []) });
    this.body.userData = this;
    this._position = new Vec3();
    this._rotation = new Quat();
  }

  get velocity() { return this.body.velocity; }
  get angularVelocity() { return this.body.angularVelocity; }

  onAttach() {
    const e = this.entity;
    this.body.teleport(e.getWorldPosition(new Vec3()), e.getWorldRotation(new Quat()));
    this.scene.physics.addBody(this.body);
    this._remember();
  }

  onDetach() { this.scene?.physics.removeBody(this.body); }

  teleport(position, rotation) {
    this.body.teleport(position, rotation);
    this._push(1);
  }

  _remember() {
    this._position.copy(this.entity.position);
    this._rotation.copy(this.entity.rotation);
  }

  /** Entity to body, if a script has moved the entity since we last wrote to it. */
  _pull() {
    const e = this.entity, b = this.body;
    b.enabled = this.enabled && e.isActive;
    if (e.position.equals(this._position) && Math.abs(e.rotation.dot(this._rotation)) > 1 - 1e-12) return;
    const position = e.getWorldPosition(new Vec3()), rotation = e.getWorldRotation(new Quat());
    if (b.type === 'kinematic') b._target = { position, rotation };
    else b.teleport(position, rotation);
    this._remember();
  }

  /** Body to entity, blending between the last two steps so motion is smooth at any frame rate. */
  _push(alpha) {
    const b = this.body;
    if (b.type === 'static' || !b.enabled) return;
    pos.lerpVectors(b.previousPosition, b.position, alpha);
    rot.slerpQuats(b.previousRotation, b.rotation, alpha);
    this.entity.setWorldPose(pos, rot);
    this._remember();
  }
}

const pos = new Vec3();
const rot = new Quat();

export const Shapes = {
  /** `size` is the full width, height and depth. */
  box: (size, options) => new BoxShape({ size, ...options }),
  sphere: (radius, options) => new SphereShape({ radius, ...options }),
  /** `height` includes both rounded ends. */
  capsule: (radius, height, options) => new CapsuleShape({ radius, height, ...options }),
  /** Endless ground for a static body, from a smooth `height(x, z)` function. */
  terrain: (height, options) => new TerrainShape({ height, ...options }),
};

/** Copies script-made moves into the physics world. */
export function pullEntities(world) {
  for (const b of world.bodies) b.userData?._pull?.();
}

export function pushEntities(world, alpha) {
  for (const b of world.bodies) b.userData?._push?.(alpha);
}

/** Calls the collision hooks on components of the entities involved in the last step. */
export function dispatchContacts(world) {
  for (const c of [...world.contacts.values()]) {
    if (c.touching) notify(c, c.wasTouching ? 'Stay' : 'Enter');
    else if (c.wasTouching) notify(c, 'Exit');
  }
  for (const c of [...world.endedContacts]) notify(c, 'Exit');
}

function notify(contact, phase) {
  if (contact.isTrigger && phase === 'Stay') return;
  const a = contact.bodyA.userData?.entity, b = contact.bodyB.userData?.entity;
  const hook = `${contact.isTrigger ? 'onTrigger' : 'onCollision'}${phase}`;
  if (a) call(a, hook, contact, b, contact.shapeA, contact.shapeB, -1);
  if (b) call(b, hook, contact, a, contact.shapeB, contact.shapeA, 1);
}

function call(entity, hook, contact, other, shape, otherShape, sign) {
  let payload;
  for (const component of [...entity.components]) {
    if (component[hook] === Component.prototype[hook] || !component.enabled || entity.destroyed) continue;
    payload ??= contact.isTrigger ? { other: other ?? null, shape, otherShape } : describe(contact, other, shape, otherShape, sign);
    component[hook](payload);
  }
}

function describe(contact, other, shape, otherShape, sign) {
  const p = contact.points[0];
  return {
    /** The other entity; null if it no longer exists. */
    other: other ?? null,
    shape,
    otherShape,
    point: p ? new Vec3(p.x, p.y, p.z) : null,
    /** Points toward the entity receiving the event. */
    normal: p ? new Vec3(p.nx * sign, p.ny * sign, p.nz * sign) : null,
    impulse: contact.impulse,
    /** Closing speed before the impact, in m/s. */
    speed: contact.approachSpeed,
  };
}
