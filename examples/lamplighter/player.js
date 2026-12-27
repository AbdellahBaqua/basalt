import { Component, RigidBody, Vec3, clamp, damp, dampAngle } from '../../src/index.js';

const JUMP_HEIGHT = 1.75;
const COYOTE_TIME = 0.1;
const JUMP_BUFFER = 0.13;

/** Rolls the marble. Set `move` (world space, length up to 1) and call `jump()`; it doesn't care who is steering. */
export class Player extends Component {
  move = new Vec3();
  topSpeed = 10;
  grounded = false;
  frozen = false;

  _sinceGround = 1;
  _sinceJump = 1;

  onStart() { this.body = this.entity.get(RigidBody).body; }

  jump() { this._sinceJump = 0; }

  onFixedUpdate(dt) {
    const { body } = this, v = body.velocity;
    if (this.frozen) {
      body.applyForce(push.copy(v).scale(-3 * body.mass));
      return;
    }
    const ground = body.groundContact(0.5);
    this.grounded = ground !== null;
    this._sinceGround = this.grounded ? 0 : this._sinceGround + dt;

    // Steer by how far the marble is from the speed we want, measured against the ground,
    // so that braking and turning feel the same on a moving platform.
    const base = ground ? ground.body.velocityAt(body.position, under) : under.set(0, 0, 0);
    const steering = this.move.lengthSq() > 1e-4;
    push.copy(this.move).clampLength(1).scale(this.topSpeed).add(base).sub(v);
    push.y = 0;
    if (steering) push.scale(4).clampLength(this.grounded ? 24 : 9);
    else push.scale(this.grounded ? 1.6 : 0).clampLength(8);
    body.applyForce(push.scale(body.mass));

    if (this._sinceJump < JUMP_BUFFER && this._sinceGround < COYOTE_TIME) {
      body.wake();
      v.y = Math.max(base.y, 0) + Math.sqrt(2 * -this.scene.physics.gravity.y * JUMP_HEIGHT);
      this._sinceJump = this._sinceGround = 1;
      this.engine?.audio.noise({ frequency: 500, to: 1400, filter: 'bandpass', duration: 0.12, volume: 0.12 });
    }
    this._sinceJump += dt;
  }

  onCollisionEnter({ speed, other }) {
    if (speed < 1.2) return;
    const audio = this.engine?.audio, wood = other?.tags.has('wood');
    audio?.noise({ frequency: wood ? 900 : 420, to: 120, duration: 0.13, volume: clamp(speed * 0.045, 0.03, 0.5) });
    audio?.tone({ type: 'sine', frequency: wood ? 190 : 120, to: 55, duration: 0.12, volume: clamp(speed * 0.04, 0.02, 0.45) });
  }

  onUpdate() {
    // The rolling sound follows speed, and fades out in the air.
    this._roll ??= this.engine?.audio.noiseLoop({ frequency: 200 });
    const v = this.body.velocity, speed = Math.hypot(v.x, v.z);
    this._roll?.set({ volume: this.grounded ? clamp(speed * 0.012, 0, 0.13) : 0, frequency: 110 + speed * 45 });
  }

  onDetach() { this._roll?.stop(); }
}

const push = new Vec3();
const under = new Vec3();

/** Turns keyboard, gamepad and touch input into moves relative to the camera. */
export class PlayerInput extends Component {
  constructor(camera) {
    super();
    this.camera = camera;
  }

  onUpdate() {
    const { input } = this.engine, player = this.entity.get(Player);
    const x = input.axis('moveX'), y = input.axis('moveY'), { yaw } = this.camera;
    player.move.set(x * Math.cos(yaw) - y * Math.sin(yaw), 0, -x * Math.sin(yaw) - y * Math.cos(yaw)).clampLength(1);
    if (input.wasPressed('jump')) player.jump();
  }
}

/** Orbits the marble. It drifts round behind the direction of travel unless the player is steering it. */
export class FollowCamera extends Component {
  yaw = 0;
  pitch = 0.42;
  distance = 8.5;
  /** On the title screen the camera circles by itself. */
  showcase = false;

  _sinceLook = 10;
  _focus = null;
  _reach = 8.5;

  onLateUpdate(dt) {
    const t = this.target, body = t.get(RigidBody).body, { input } = this.engine;
    this._focus ??= t.position.clone();
    this._look(input, dt);

    if (this.showcase) {
      this.yaw += dt * 0.08;
    } else if (this._sinceLook > 1.2) {
      const v = body.velocity, speed = Math.hypot(v.x, v.z);
      // Rolling toward the camera shouldn't whip it around, so the pull weakens as the angle grows.
      const heading = Math.atan2(-v.x, -v.z), facing = Math.cos(heading - this.yaw);
      this.yaw = dampAngle(this.yaw, heading, clamp((speed - 1.5) * 0.16, 0, 1.1) * clamp(facing + 0.75, 0, 1), dt);
    }

    this._focus.x = damp(this._focus.x, t.position.x, 14, dt);
    this._focus.z = damp(this._focus.z, t.position.z, 14, dt);
    this._focus.y = damp(this._focus.y, t.position.y, 7, dt);

    const cp = Math.cos(this.pitch);
    back.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);
    eye.copy(this._focus);
    eye.y += 0.8;
    const wall = this.scene.physics.raycast(eye, back, this.distance + 0.4, { mask: 2 });
    const reach = wall ? Math.max(1.5, wall.distance - 0.4) : this.distance;
    // Pull in at once so a wall never blocks the view, but ease back out.
    this._reach = reach < this._reach ? reach : damp(this._reach, reach, 3, dt);

    // The title panel covers the left side, so aim left of the marble to slide it into the open part.
    const aside = this.showcase && this.engine.canvas.clientWidth > 800 ? this._reach * 0.32 : 0;
    eye.x -= Math.cos(this.yaw) * aside;
    eye.z += Math.sin(this.yaw) * aside;
    this.entity.position.copy(eye).addScaled(back, this._reach);
    this.entity.lookAt(eye);
  }

  _look(input, dt) {
    let dx = input.axis('lookX') * dt * 900, dy = input.axis('lookY') * dt * 600;
    if (!input.suspended && (input.pointerLocked || input.isDown('Mouse0') || input.isDown('Mouse2'))) {
      dx += input.mouse.dx;
      dy += input.mouse.dy;
    }
    dx += this.touchLook?.dx ?? 0;
    dy += this.touchLook?.dy ?? 0;
    if (this.touchLook) this.touchLook.dx = this.touchLook.dy = 0;
    this._sinceLook = Math.abs(dx) + Math.abs(dy) > 0.5 ? 0 : this._sinceLook + dt;
    this.yaw -= dx * 0.0032;
    this.pitch = clamp(this.pitch + dy * 0.0026, -0.1, 1.3);
    if (!input.suspended && input.mouse.wheel) this.distance = clamp(this.distance * (1 + input.mouse.wheel * 0.0008), 5, 14);
  }
}

const back = new Vec3();
const eye = new Vec3();
