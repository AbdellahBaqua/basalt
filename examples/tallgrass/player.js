import { CharacterController, Component, RigidBody, Shapes, Vec3, clamp, damp, lerp } from '../../src/index.js';
import { LAYER } from './land.js';

const HEIGHT = 1.8;
const EYE = 0.72;
/** Meters in which water takes half of a rider's speed. */
const WADE = 6;
/** Meters between the middles of two riders who touch. */
const ELBOWS = 1;

/**
 * The player's body. It walks like any character, and while `glide` is held it stops walking altogether and slides:
 * gravity pulls it down the slopes, the ground carries it through hollows, and crests throw it into the air.
 */
export class Hero extends CharacterController {
  radius = 0.35;
  height = HEIGHT;
  mass = 80;
  speed = 5.6;
  jumpHeight = 1.15;
  jumpCooldown = 2;

  /** What the player wants, set by PlayerInput or by a script. `stick` is sideways and forward, -1 to 1. */
  stick = { x: 0, y: 0 };
  glide = false;
  yaw = 0;

  health = 100;
  fallen = false;
  /** Meters covered over the ground. */
  distance = 0;
  /** Asked how much of a strawman's blow gets through, 0 to 1. The sword answers. */
  defend = null;
  /** Called with the damage and the direction it came from. */
  onHurt = null;
  onFall = null;
  /** Called with the speed of the impact. */
  onLand = null;

  gliding = false;
  /** Sideways pull while turning on a glide, in m/s²; the camera leans with it. */
  carve = 0;

  /** The highest speed over the ground, in m/s. */
  limit = Infinity;
  /** `(x, z, visit)`: calls `visit(x, z, radius, bottom, top)` for everything solid around a place. */
  obstacles = null;
  /** `(visit)`: calls `visit(position, velocity)` for every other rider. */
  riders = null;
  /** Called with the speed at which the player ran into something, or someone. */
  onCrash = null;
  /** In a pond right now. */
  wading = false;
  /** Called with the speed on the way into a pond. */
  onSplash = null;

  _before = new Vec3();
  _safe = 0;
  /** Seconds since the last pond, and the speed that it left. */
  _dry = Infinity;
  _left = 0;

  onAttach() {
    this.entity.add(new RigidBody({
      shape: Shapes.capsule(this.radius, this.height, { friction: 0, layer: LAYER.PLAYER, mask: LAYER.WORLD | LAYER.ENEMY }),
      mass: this.mass, fixedRotation: true, canSleep: false, linearDamping: 0,
    }));
    super.onAttach();
  }

  get speedOverGround() { return Math.hypot(this.body.velocity.x, this.body.velocity.z); }

  /** `attacker` is the strawman behind the blow, if it can be turned aside. */
  hurt(amount, push, attacker = null) {
    if (this.fallen) return;
    const through = attacker ? this.defend?.(attacker) ?? 1 : 1;
    if (through === 0) return;
    if (through < 1) { amount *= through; push.scale(through); }
    this.health = Math.max(0, this.health - amount);
    this._safe = 0;
    this.body.applyImpulse(push);
    this.onHurt?.(amount, push);
    if (this.health > 0) return;
    this.fallen = true;
    this.onFall?.();
  }

  onFixedUpdate(dt) {
    const v = this.body.velocity, wasGrounded = this.grounded;
    this.distance += this.speedOverGround * dt;
    this._safe += dt;
    if (this._safe > 5 && !this.fallen) this.health = Math.min(100, this.health + 9 * dt);

    this.gliding = this.glide && !this.fallen;
    if (this.gliding) {
      this._slide(dt);
    } else {
      this.carve = 0;
      const { x, y } = this.fallen ? { x: 0, y: 0 } : this.stick, s = Math.sin(this.yaw), c = Math.cos(this.yaw);
      this.move.set(x * c - y * s, 0, -x * s - y * c);
      // Coming out of a glide takes a few strides.
      this.acceleration = this.speedOverGround > this.speed * 1.3 ? 14 : 42;
      super.onFixedUpdate(dt);
    }
    if (this.touched && !wasGrounded) {
      const impact = -this._before.dot(this.scene.terrain.normalAt(this.body.position.x, this.body.position.z, normal));
      if (impact > 2.5) this.onLand?.(impact);
    }
    this._wade(dt);
    if (this.obstacles) this._meet(dt);
    if (this.riders) this._bump();
    const over = this.speedOverGround / this.limit;
    if (over > 1) {
      v.x /= over;
      v.z /= over;
      if (this.grounded) v.y /= over;
    }
    this._before.copy(v);
  }

  /** A pond takes half of the speed, whatever it was, and no more than that however long the way through it is. */
  _wade(dt) {
    const p = this.body.position, v = this.body.velocity;
    if (p.y - HEIGHT / 2 >= this.scene.terrain.waterAt(p.x, p.z) + 0.2) {
      this.wading = false;
      this._dry += dt;
      return;
    }
    const speed = v.length();
    if (!this.wading) this.onSplash?.(speed);
    // Skipping over the water like a stone is still one pond.
    if (this._dry > 0.5) this._left = speed / 2;
    this.wading = true;
    this._dry = 0;
    if (speed > this._left) v.scale(Math.max(Math.exp((-Math.LN2 / WADE) * speed * dt), this._left / speed));
  }

  /** Stops a fast rider at trees and rocks. In one step they would be past a trunk before the physics notice it. */
  _meet(dt) {
    const p = this.body.position, v = this.body.velocity, feet = p.y - HEIGHT / 2, speed = this.speedOverGround;
    if (speed < 9) return;
    const mx = v.x * dt, mz = v.z * dt, a = mx * mx + mz * mz;
    let first = 1, nx = 0, nz = 0;
    this.obstacles(p.x, p.z, (x, z, radius, bottom, top) => {
      // Low rocks are left to the physics: they throw a rider up instead of stopping them.
      if (feet > top - 0.6 || feet + 1.5 < bottom) return;
      const dx = p.x - x, dz = p.z - z, reach = radius + this.radius, b = dx * mx + dz * mz, c = dx * dx + dz * dz - reach * reach;
      if (b >= 0 || b * b < a * c) return;
      const t = c <= 0 ? 0 : (-b - Math.sqrt(b * b - a * c)) / a;
      if (t >= first) return;
      first = t;
      nx = dx + mx * t;
      nz = dz + mz * t;
    });
    const length = Math.hypot(nx, nz);
    if (first === 1 || length < 1e-6) return;
    nx /= length;
    nz /= length;
    // What went straight at it is gone, but for a small bounce. The rest slides past.
    const into = -(v.x * nx + v.z * nz);
    v.x += nx * into * 1.2;
    v.z += nz * into * 1.2;
    if (this.grounded) v.y *= this.speedOverGround / speed;
    if (into > 4) this.onCrash?.(into);
  }

  /** Riders push each other away. Each computer does this for its own rider, so it is half of the push. */
  _bump() {
    const p = this.body.position, v = this.body.velocity;
    this.riders((q, w) => {
      const dx = p.x - q.x, dz = p.z - q.z, far = Math.hypot(dx, dz);
      if (far > ELBOWS || far < 1e-3 || Math.abs(p.y - q.y) > 1.7) return;
      const nx = dx / far, nz = dz / far, closing = (w.x - v.x) * nx + (w.z - v.z) * nz;
      const push = ((ELBOWS - far) * 4 + Math.max(closing, 0) * 0.5 + closing) / 2;
      if (push <= 0) return;
      v.x += nx * push;
      v.z += nz * push;
      if (closing > 2) this.onCrash?.(closing);
    });
  }

  _slide(dt) {
    const v = this.body.velocity, { x, y } = this.stick, ground = this.findGround(dt), gravity = -this.scene.physics.gravity.y;
    const { terrain } = this.scene;
    // The skis point where the player looks, turned a little by the left and right keys.
    const heading = this.yaw - x * 0.65;
    ahead.set(-Math.sin(heading), 0, -Math.cos(heading));
    if (ground) {
      const n = ground.normal;
      ahead.addScaled(n, -ahead.dot(n)).normalize();
      side.copy(v).addScaled(n, -v.dot(n));
      const along = side.dot(ahead);
      side.addScaled(ahead, -along);
      const slip = side.length();
      if (along > 0) {
        // The edges bite: sideways motion turns into forward motion, at a small loss.
        const kept = slip * Math.exp(-2.8 * dt);
        const faster = Math.sqrt(along * along + (slip * slip - kept * kept) * 0.82);
        v.addScaled(ahead, faster - along).addScaled(side, slip > 1e-6 ? kept / slip - 1 : 0);
        this.carve = damp(this.carve, clamp(slip * 2.8, 0, 22) * Math.sign(side.x * -Math.cos(heading) + side.z * Math.sin(heading)), 8, dt);
      } else {
        // Pointing uphill or backward: scrape to a stop.
        v.scale(Math.exp(-1.6 * dt));
        this.carve = damp(this.carve, 0, 8, dt);
      }
      const speed = v.length();
      if (y > 0.1 && speed < 8) v.addScaled(ahead, 4.5 * y * dt);
      // Facing down the mountain, a push now and then keeps a slow glide from dying in a dip.
      else if (y > -0.1 && speed < 5 && ahead.x * terrain.down.x + ahead.z * terrain.down.z > 0.3) v.addScaled(ahead, 3 * dt);
      const drag = 0.35 + 0.0044 * speed * speed + (y < -0.1 ? -y * 8 : 0);
      if (speed > 0) v.scale(Math.max(0, speed - drag * dt) / speed);
    } else {
      this.carve = damp(this.carve, 0, 5, dt);
      v.x += Math.cos(this.yaw) * x * 4 * dt;
      v.z -= Math.sin(this.yaw) * x * 4 * dt;
      // Bent knees follow small bumps; only a real crest lifts off.
      const p = this.body.position, gap = p.y - HEIGHT / 2 - terrain.heightAt(p.x, p.z);
      if (gap < 0.5 && v.y < 3 && this._sinceJump > 0.5) v.y -= gravity * 0.7 * dt;
    }
    this.tryJump(dt, Math.max(v.y, 0));
  }
}

const ahead = new Vec3();
const side = new Vec3();
const normal = new Vec3();

/** Reads the keyboard and mouse, and passes on what the player wants. */
export class PlayerInput extends Component {
  hero = null;
  eyes = null;
  hands = null;
  tricks = null;
  flashlight = null;
  /** Multiplies the speed of the mouse. */
  sensitivity = 1;
  /** Before the start of a race: the player can look around, but not move. */
  held = false;

  onUpdate(dt) {
    const { input, canvas } = this.engine, { hero, eyes, hands, held } = this, m = input.mouse;
    hero.stick.x = held ? 0 : input.axis('moveX');
    hero.stick.y = held ? 0 : input.axis('moveY');
    hero.glide = !held && input.isDown('glide');
    if (!held && input.wasPressed('jump')) hero.jump();
    if (!input.suspended) {
      eyes.look(m.dx * 0.0021 * this.sensitivity, m.dy * 0.0021 * this.sensitivity);
      // Without a captured mouse the cursor runs into the edge of the window, so the edges keep turning the view.
      if (!input.pointerLocked && m.inside) eyes.look(edge(m.x / canvas.clientWidth) * 2.6 * dt, edge(m.y / canvas.clientHeight) * 1.3 * dt);
    }
    eyes.look(input.axis('lookX') * 0.04, input.axis('lookY') * 0.03);

    if (input.wasPressed('trick')) {
      const { x, y } = hero.stick;
      this.tricks?.do(x < -0.5 ? 'heelflip' : x > 0.5 ? 'shove' : y < -0.5 ? 'treflip' : 'kickflip');
    }

    if (input.wasPressed('KeyT')) this.flashlight?.toggle();
    const { slots } = hands;
    if (input.wasPressed('Digit1')) hands.take(slots[0]);
    if (input.wasPressed('Digit2')) hands.take(slots[1]);
    if (input.wasPressed('KeyQ') || (!input.suspended && Math.abs(m.wheel) > 20)) hands.take(slots[hands.holding === slots[0] ? 1 : 0]);
    if (!held && input.wasPressed('fire')) hands.attack();
    if (input.wasPressed('KeyR')) hands.reload();
    hands.aiming = !held && (input.isDown('aim') || input.wasPressed('aim'));
    if (input.wasPressed('smoke')) hands.smoke();
    hands.inhaling = input.isDown('smoke');
  }

  onDetach() {
    this.hero.stick.x = this.hero.stick.y = 0;
    this.hero.glide = false;
  }
}

/** 0 in the middle of the window, rising to 1 (or -1) over the outer eighth of it. */
const edge = (t) => clamp((Math.abs(t - 0.5) - 0.375) * 8, 0, 1) * Math.sign(t - 0.5);

/** First-person camera: looks around, bobs with each step, and leans into turns. */
export class Eyes extends Component {
  hero = null;
  hands = null;
  camera = null;
  yaw = 0;
  pitch = 0;
  /** 0 to 1: how much of the bobbing and shaking to show. */
  motion = 1;
  /** On the title screen the view turns slowly by itself. */
  showcase = false;

  /** Runs once per stride. */
  onStep = null;
  stride = 0;
  walking = 0;

  _dip = 0;
  _dipSpeed = 0;
  _crouch = 0;
  _roll = 0;
  _kick = 0;
  _shake = 0;
  _wide = 0;
  /** How far the view is turned away from where the player is headed. */
  _apart = 0;

  look(dx, dy) {
    const { hands } = this, slow = lerp(1, (hands?.zoom ?? 40) / 73, hands?.aim ?? 0);
    this.yaw -= dx * slow;
    if (hands?.free) this._apart -= dx * slow;
    this.pitch = clamp(this.pitch - dy * slow, -1.45, 1.45);
    this.hero.yaw = this.yaw - this._apart;
  }

  /** Throws the view upward, as a shot does. */
  kick(amount) { this._kick += amount; }
  shake(amount) { this._shake = Math.min(1, this._shake + amount); }
  dip(speed) { this._dipSpeed -= Math.min(speed, 16) * 0.28; }

  onLateUpdate(dt) {
    const { hero, entity } = this, speed = hero.speedOverGround;
    if (this.showcase) { this.yaw += dt * 0.035; hero.yaw = this.yaw; }
    if (this._apart && !this.hands?.free) {
      // Done looking around: the view comes back, the short way.
      const apart = this._apart - Math.round(this._apart / (Math.PI * 2)) * Math.PI * 2;
      this._apart = Math.abs(apart) < 1e-3 ? 0 : damp(apart, 0, 9, dt);
      this.yaw = hero.yaw + this._apart;
    }

    // One spring takes landings, another the weight of a low stance.
    this._dipSpeed += (-this._dip * 130 - this._dipSpeed * 15) * dt;
    this._dip += this._dipSpeed * dt;
    this._crouch = damp(this._crouch, hero.gliding ? 0.3 : 0, 8, dt);
    this.walking = damp(this.walking, hero.grounded && !hero.gliding ? clamp(speed / hero.speed, 0, 1) : 0, 10, dt);
    const before = Math.floor(this.stride);
    this.stride += (hero.grounded && !hero.gliding ? speed : 0) * dt * 0.42;
    if (Math.floor(this.stride) !== before) this.onStep?.();

    const m = this.motion, step = this.stride * Math.PI * 2;
    this._kick = damp(this._kick, 0, 9, dt);
    this._shake = damp(this._shake, 0, 6, dt);
    this._roll = damp(this._roll, clamp(hero.carve * -0.012, -0.2, 0.2), 7, dt);
    const t = this.scene.time * 34, jolt = this._shake * 0.035 * m;

    const drop = hero.fallen ? 1.25 : 0;
    this._fall = damp(this._fall ?? 0, drop, 3.2, dt);
    entity.position.copy(hero.entity.position);
    entity.position.y += EYE - this._crouch - this._fall + (clamp(this._dip, -0.5, 0.2) + (0.5 - 0.5 * Math.cos(step)) * 0.045 * this.walking) * m;
    entity.rotation.setEuler(
      clamp(this.pitch + this._kick + Math.sin(t) * jolt, -1.5, 1.5),
      this.yaw + Math.sin(t * 1.3 + 1) * jolt,
      (this._roll + Math.sin(step / 2) * 0.004 * this.walking) * m + this._fall * 0.45,
    );

    this._wide = damp(this._wide, hero.gliding || !hero.grounded ? clamp((speed - 6) * 0.55, 0, 14) * m : 0, 4, dt);
    this.camera.fov = lerp(62 + this._wide, this.hands?.zoom ?? 40, this.hands?.aim ?? 0);
  }
}
