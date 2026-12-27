import { Component } from '../core/component.js';
import { Vec3 } from '../math/vec3.js';
import { RigidBody, Shapes } from './rigidbody.js';

/**
 * Walking and jumping for an upright capsule. It decides nothing by itself: set `move`
 * (world-space direction, length up to 1) and call `jump()` from your own input code.
 * The entity's origin is the middle of the capsule.
 */
export class CharacterController extends Component {
  radius = 0.35;
  height = 1.8;
  mass = 75;
  speed = 5;
  /** How fast it reaches full speed, in m/s². */
  acceleration = 45;
  airAcceleration = 10;
  jumpHeight = 1.1;
  /** Still allowed to jump this long after leaving a ledge, in seconds. */
  coyoteTime = 0.1;
  /** A jump requested this long before landing still counts, in seconds. */
  jumpBuffer = 0.12;
  /** Time from one jump to the next, in seconds. */
  jumpCooldown = 0;
  /** Slopes steeper than this many degrees can't be walked on. */
  maxSlope = 50;

  move = new Vec3();
  grounded = false;
  /** Had footing in this step, even if it jumped right off again. */
  touched = false;

  _sinceGround = Infinity;
  _sinceJump = Infinity;
  _sinceTakeoff = Infinity;

  onAttach() {
    this.body = this.entity.get(RigidBody)?.body ?? this.entity.add(new RigidBody({
      // Without friction the capsule can't hang on walls; braking is done below instead.
      shape: Shapes.capsule(this.radius, this.height, { friction: 0 }),
      mass: this.mass,
      fixedRotation: true,
      canSleep: false,
      linearDamping: 0,
    })).body;
  }

  jump() { this._sinceJump = 0; }

  /** Seconds until the next jump is possible. */
  get jumpWait() { return Math.max(0, this.jumpCooldown - this._sinceTakeoff); }

  /** Updates `grounded` and returns the contact underfoot, if any. Subclasses with their own way of moving can use it. */
  findGround(dt) {
    const ground = this.body.groundContact(Math.cos((this.maxSlope * Math.PI) / 180));
    // Moving away from the surface, not just upward: going up a steep hill is still walking.
    this.grounded = ground !== null && tmp.copy(this.body.velocity).sub(ground.body.velocity).dot(ground.normal) < 2;
    this.touched = this.grounded;
    this._sinceGround = this.grounded ? 0 : this._sinceGround + dt;
    return this.grounded ? ground : null;
  }

  /** Jumps if that was asked for a moment ago and there was footing a moment ago. */
  tryJump(dt, baseSpeed = 0) {
    const jumping = this._sinceJump <= this.jumpBuffer && this._sinceGround <= this.coyoteTime && this.jumpWait <= 1e-9;
    if (jumping) {
      this.body.velocity.y = baseSpeed + Math.sqrt(2 * -this.scene.physics.gravity.y * this.jumpHeight);
      this._sinceJump = this._sinceGround = Infinity;
      this._sinceTakeoff = 0;
      this.grounded = false;
    }
    this._sinceJump += dt;
    this._sinceTakeoff += dt;
    return jumping;
  }

  onFixedUpdate(dt) {
    const v = this.body.velocity, ground = this.findGround(dt);

    // Steer relative to whatever is underfoot, so moving platforms carry the character.
    const base = this.grounded ? ground.body.velocityAt(this.body.position, baseVelocity) : baseVelocity.set(0, 0, 0);
    want.set(this.move.x, 0, this.move.z).clampLength(1).scale(this.speed);
    if (this.grounded) {
      // Follow the slope instead of launching off it.
      const n = ground.normal;
      want.addScaled(n, -want.dot(n));
      v.addScaled(n, -Math.max(0, v.dot(n) - base.dot(n)));
      this.body.applyForce(tmp.copy(this.scene.physics.gravity).addScaled(n, -this.scene.physics.gravity.dot(n)).scale(-this.body.mass));
    }
    const delta = tmp.copy(want).add(base).sub(v);
    if (!this.grounded) {
      delta.y = 0;
      if (this.move.lengthSq() < 1e-4) delta.scale(0);
    }
    v.add(delta.clampLength((this.grounded ? this.acceleration : this.airAcceleration) * dt));
    this.tryJump(dt, base.y);
  }
}

const want = new Vec3();
const tmp = new Vec3();
const baseVelocity = new Vec3();
