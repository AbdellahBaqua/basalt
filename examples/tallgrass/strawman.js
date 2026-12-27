import { CharacterController, Component, PointJoint, Quat, RigidBody, Shapes, Vec3, clamp, damp, dampAngle, lerp } from '../../src/index.js';
import { strawmanParts } from './looks.js';
import { LAYER } from './land.js';
import { dress, sounds } from './effects.js';

/** Height of the body's center above the ground, for size 1. */
const CENTER = 0.7;
const SIGHT = 30;
const GIVE_UP = 75;
const STRIKE_REACH = 2.5;
/** How long one is off balance after a parry. */
const REEL_TIME = 1.6;
const REMAINS_TIME = 9;

/**
 * A scarecrow that has left its post. It wanders until it sees or hears the player, then gives chase
 * and jabs with its pitchfork. It is a physical body all along, and falls apart into jointed pieces.
 */
export class Strawman extends Component {
  hero = null;
  effects = null;
  size = 1;
  /** Called when it has been cut down. */
  onFell = null;

  state = 'wander';
  yaw = 0;

  _t = 0;
  _heading = 0;
  _pause = 0;
  _phase = Math.random() * 10;
  _lost = 0;
  _wince = 0;

  onAttach() {
    const k = this.size, big = k > 1.2;
    this.health = big ? 320 : 100;
    this.damage = big ? 30 : 15;
    this.runSpeed = big ? 3.9 : 4.7;
    this.pitch = big ? 0.6 : 0.9 + Math.random() * 0.3;
    this.headShape = Shapes.sphere(0.21 * k, { offset: [0, (1.66 - CENTER) * k, 0], friction: 0, layer: LAYER.ENEMY, mask: SOLID });
    this.body = this.entity.add(new RigidBody({
      shapes: [Shapes.capsule(0.27 * k, 1.4 * k, { friction: 0, layer: LAYER.ENEMY, mask: SOLID }), this.headShape],
      mass: 45 * k ** 3, fixedRotation: true, canSleep: false, linearDamping: 0,
    })).body;
    this.walker = this.entity.add(new CharacterController({ height: 1.4 * k, radius: 0.27 * k, speed: 1.3 }));
    this.yaw = this._heading = Math.random() * Math.PI * 2;

    this.rig = this.scene.create({ parent: this.entity, position: [0, -CENTER * k, 0], scale: k });
    this.parts = {};
    for (const [name, part] of Object.entries(strawmanParts)) {
      const pivot = this.scene.create({ parent: this.parts[part.parent]?.pivot ?? this.rig, position: part.pivot });
      const visual = this.scene.create({ parent: pivot, position: part.offset, rotation: part.tilt });
      this.parts[name] = { pivot, visual: dress(visual, part.meshes) };
    }
  }

  get alive() { return this.health > 0; }
  get aware() { return this.state !== 'wander' && this.state !== 'notice'; }

  /** A loud noise: anyone near enough comes to look. */
  hear(from, range) {
    if (!this.alive || this.state !== 'wander' || from.distanceTo(this.body.position) > range) return;
    this._enter('notice');
  }

  _enter(state) {
    this.state = state;
    this._t = 0;
    const at = this.body.position;
    if (state === 'notice') sounds.growl(this.engine?.audio, at, this.pitch);
    if (state === 'windup') sounds.windup(this.engine?.audio, at, this.pitch);
    if (state === 'strike') sounds.lunge(this.engine?.audio, at);
  }

  /** Its blow was turned aside: it staggers back with its guard wide open. */
  reel(away) {
    if (!this.alive) return;
    this._enter('reel');
    this._wince = 1;
    this.body.velocity.copy(away).scale(2.8);
  }

  _sees() {
    const eye = head.copy(this.body.position).add({ x: 0, y: 0.95 * this.size, z: 0 }), target = to.copy(this.hero.body.position).sub(eye);
    const d = target.length();
    if (d > SIGHT || this.hero.fallen) return false;
    const ahead = (-Math.sin(this.yaw) * target.x - Math.cos(this.yaw) * target.z) / d;
    if (d > 9 && ahead < 0.1) return false;
    return !this.scene.physics.raycast(eye, target, d, { mask: LAYER.WORLD });
  }

  onFixedUpdate(dt) {
    const { walker, hero, body } = this;
    this._t += dt;
    const gap = to.copy(hero.body.position).sub(body.position), rise = Math.abs(gap.y);
    gap.y = 0;
    const d = gap.length(), toward = Math.atan2(-gap.x, -gap.z);
    walker.acceleration = 20;
    let speed = 0, face = this._heading;

    switch (this.state) {
      case 'wander':
        this._pause -= dt;
        if (this._t > 4) {
          this._t = Math.random() * 2;
          this._heading += (Math.random() - 0.5) * 2.4;
          if (Math.random() < 0.3) this._pause = 1.5 + Math.random() * 2.5;
          // Nobody strays out of the player's world for good.
          if (d > 60) this._heading = toward + (Math.random() - 0.5) * 1.6;
        }
        speed = this._pause > 0 ? 0 : 1.3;
        if (((this._look = (this._look ?? Math.random() * 0.25) - dt) < 0)) {
          this._look = 0.25;
          if (this._sees()) this._enter('notice');
        }
        break;
      case 'notice':
        face = toward;
        if (this._t > 0.55) this._enter('chase');
        break;
      case 'chase':
        face = toward;
        speed = this.runSpeed * (0.92 + 0.08 * Math.sin(this._phase));
        this._lost = d > GIVE_UP ? this._lost + dt : 0;
        if (hero.fallen || this._lost > 3) { this._heading = this.yaw; this._enter('wander'); } else if (d < STRIKE_REACH * 0.85 * this.size && rise < 1.6) this._enter('windup');
        break;
      case 'windup':
        face = toward;
        if (this._t > 0.5) {
          this._enter('strike');
          this._struck = false;
          body.applyImpulse(gap.clone().normalize().scale(body.mass * 4.2));
        }
        break;
      case 'strike':
        face = this.yaw;
        walker.acceleration = 3;
        if (!this._struck && this._t > 0.08 && d < STRIKE_REACH * this.size && rise < 1.6 && Math.cos(toward - this.yaw) > 0.6) {
          this._struck = true;
          hero.hurt(this.damage, gap.normalize().scale(300 * this.size).add({ x: 0, y: 110, z: 0 }), this);
        }
        if (this.state === 'strike' && this._t > 0.24) this._enter('recover');
        break;
      case 'reel':
        face = this.yaw;
        walker.acceleration = 6;
        if (this._t > REEL_TIME) this._enter('chase');
        break;
      case 'recover':
        face = toward;
        if (this._t > 0.65) this._enter('chase');
        break;
      case 'stagger':
        face = this.yaw;
        walker.acceleration = 7; // Slides, instead of digging in its heels.
        if (this._t > 0.42) this._enter('chase');
        break;
    }

    this.yaw = dampAngle(this.yaw, face, this.state === 'wander' ? 2.5 : 8, dt);
    walker.speed = Math.max(speed, 0.01);
    walker.move.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw)).scale(speed > 0 ? 1 : 0);
  }

  onCollisionEnter({ other, point, normal }) {
    // Run down by someone coming off a slope.
    if (other !== this.hero.entity || !this.hero.gliding) return;
    const rush = tmp.copy(this.hero._before).sub(this.body.velocity).length();
    if (rush < 9) return;
    this.hero.onRam?.(rush);
    this.hurt({ damage: rush * 9, point: point ?? this.body.position.clone(), impulse: tmp.copy(this.hero._before).scale(16).add({ x: 0, y: 120, z: 0 }).clone(), normal });
  }

  /** Takes damage and is knocked about. Returns whether that finished it. */
  hurt({ damage, point, impulse, head: onHead = false, cut = false }) {
    if (!this.alive) return false;
    const reeling = this.state === 'reel';
    this.health -= reeling ? damage * 2 : damage;
    this._wince = 1;
    this.effects?.straw(point, this.health > 0 ? 18 : 46, tmp.copy(impulse).normalize().clone());
    if (this.health <= 0) {
      this._collapse(point, impulse, onHead, cut);
      return true;
    }
    this.body.applyImpulse(impulse);
    if (reeling) return false;
    // The big ones shrug off small hits.
    if (this.size < 1.2 || damage > 60) this._enter('stagger');
    else if (!this.aware) this._enter('chase');
    return false;
  }

  /** Trades the walking body for loose parts, each a rigid body, tied together with joints. */
  _collapse(point, impulse, onHead, cut) {
    const { scene } = this, k = this.size, bodies = {}, remains = [];
    const severed = cut || onHead ? (onHead ? 'head' : ['armL', 'armR', 'head'][Math.floor(Math.random() * 3)]) : null;
    this.entity.refreshWorldMatrix();
    for (const [name, part] of Object.entries(strawmanParts)) {
      const { visual } = this.parts[name], [kind, size, length] = part.shape, options = { layer: LAYER.REMAINS, mask: LAYER.WORLD, friction: 0.9 };
      const shape = kind === 'box' ? Shapes.box(size.map((v) => v * k), options) : kind === 'sphere' ? Shapes.sphere(size * k, options) : Shapes.capsule(size * k, length * k, options);
      const entity = scene.create({
        name: 'Remains', position: visual.getWorldPosition(new Vec3()), rotation: visual.getWorldRotation(new Quat()),
        components: [new RigidBody({ shape, mass: part.mass * k ** 3, velocity: this.body.velocity, linearDamping: 0.15, angularDamping: 1.6 })],
      });
      dress(scene.create({ parent: entity, scale: k }), part.meshes);
      bodies[name] = entity.get(RigidBody).body;
      remains.push(entity);
    }
    for (const name of ['head', 'armL', 'armR', 'legL', 'legR']) {
      if (name === severed) continue;
      scene.physics.addJoint(new PointJoint({ bodyA: bodies.torso, bodyB: bodies[name], anchor: this.parts[name].pivot.getWorldPosition(new Vec3()) }));
    }
    // Most of the blow goes to the torso; whatever was struck off flies.
    bodies.torso.applyImpulse(impulse.clone().scale(0.6 * Math.sqrt(k)), point.clone().lerp(bodies.torso.position, 0.5));
    bodies[onHead ? 'head' : 'torso'].applyImpulse(impulse.clone().scale(onHead ? 0.2 : 0.15));
    if (severed) {
      const b = bodies[severed];
      b.velocity.add(impulse.clone().normalize().scale(4)).add({ x: 0, y: 3.2, z: 0 });
      b.applyAngularImpulse({ x: (Math.random() - 0.5) * 0.6, y: (Math.random() - 0.5) * 0.6, z: (Math.random() - 0.5) * 0.6 });
    }
    // They tumble freely at first; then the grass takes hold, or round pieces would roll down the mountain forever.
    const hold = (after, angularDamping, linearDamping) => scene.after(after, () => { for (const b of Object.values(bodies)) Object.assign(b, { angularDamping, linearDamping }); });
    hold(0.9, 7, 0.8);
    hold(2.2, 120, 0.8);
    sounds.collapse(this.engine?.audio, this.body.position);
    this.onFell?.(this, remains);
    this.entity.destroy();
  }

  // ---- Animation ----

  onUpdate(dt) {
    const v = this.body.velocity, speed = Math.hypot(v.x, v.z), { torso, head: skull, armL, armR, legL, legR, fork } = this.parts;
    this._phase += speed * dt * (2.6 / this.size) + dt * 0.3;
    this._wince = damp(this._wince, 0, 6, dt);
    const stride = clamp(speed * 0.3, 0, 0.75), swing = Math.sin(this._phase) * stride, limp = Math.sin(this._phase * 2) * stride;

    let reach = 0.25, lean = -0.05 - speed * 0.035, guard = 0.15;
    if (this.state === 'windup') { const t = clamp(this._t / 0.35, 0, 1); reach = lerp(0.25, -0.75, t); lean = lerp(-0.05, 0.24, t); guard = 0.6; }
    if (this.state === 'strike') { reach = 1.35; lean = -0.42; }
    if (this.state === 'notice') { reach = 0.6; lean = 0.1; }
    // Fork and free arm flung up, swaying to keep its feet.
    if (this.state === 'reel') { const t = this._t / REEL_TIME; reach = lerp(2.3, 0.6, t * t); lean = lerp(0.36, 0.08, t) + Math.sin(this._t * 8) * 0.09; guard = lerp(1.2, 0.2, t); }
    this._reach = damp(this._reach ?? reach, reach, this.state === 'strike' ? 32 : 11, dt);
    this._lean = damp(this._lean ?? lean, lean + this._wince * 0.5, 13, dt);
    this._guard = damp(this._guard ?? guard, guard, 8, dt);

    this.rig.rotation.setEuler(0, this.yaw, 0);
    this.rig.position.y = -CENTER * this.size + Math.abs(limp) * 0.05 * this.size;
    // A stiff, lurching walk: the whole frame rocks over the standing leg.
    torso.pivot.rotation.setEuler(this._lean, swing * 0.3, Math.sin(this._phase) * stride * 0.16);
    const tip = Math.sin(this._lean) * 0.55;
    for (const p of [skull, armL, armR]) p.pivot.position.z = tip * (p === skull ? 1.15 : 0.95);
    skull.pivot.rotation.setEuler(this._lean * 0.4 + this._wince * 0.5, Math.sin(this._phase * 0.37) * (this.aware ? 0.08 : 0.4), Math.sin(this._phase * 0.5) * 0.14);
    legL.pivot.rotation.setEuler(swing, 0, 0);
    legR.pivot.rotation.setEuler(-swing, 0, 0);
    armL.pivot.rotation.setEuler(-swing * 0.8 + this._guard * (this.aware ? 1.6 : 0.4), 0, -0.14);
    armR.pivot.rotation.setEuler(this._reach + swing * 0.25, 0, 0.12);
    fork.pivot.rotation.setEuler(-this._reach + 0.16 - this._lean * 0.3, 0, 0);
  }
}

const SOLID = LAYER.WORLD | LAYER.PLAYER | LAYER.ENEMY;
const head = new Vec3();
const to = new Vec3();
const tmp = new Vec3();

/** Keeps the field inhabited: brings strawmen in out of sight, and clears away those left behind. */
export class Horde extends Component {
  hero = null;
  eyes = null;
  effects = null;
  /** Whether new ones arrive. */
  spawning = true;
  /** Called with the running total. */
  onFell = null;

  felled = 0;
  alive = new Set();

  _wait = 0;
  _remains = [];

  /** How many roam at once. It grows as the player gets going. */
  get target() { return Math.min(12, 4 + Math.floor(this.felled / 3)); }

  spawn(position, size = 1) {
    const entity = this.scene.create({
      name: 'Strawman', position: [position.x, this.scene.terrain.heightAt(position.x, position.z) + (CENTER + 0.1) * size, position.z],
      components: [new Strawman({ hero: this.hero, effects: this.effects, size, onFell: (s, remains) => this._fell(s, remains) })],
    });
    const strawman = entity.get(Strawman);
    this.alive.add(strawman);
    return strawman;
  }

  _fell(strawman, remains) {
    this.alive.delete(strawman);
    this.felled++;
    this._remains.push({ t: 0, entities: remains });
    this.onFell?.(this.felled, strawman);
  }

  onUpdate(dt) {
    const p = this.hero.body.position;
    for (const s of this.alive) {
      if (Math.hypot(s.body.position.x - p.x, s.body.position.z - p.z) < 130) continue;
      s.entity.destroy();
      this.alive.delete(s);
    }
    for (const r of this._remains) r.t += dt;
    while (this._remains.length && (this._remains[0].t > REMAINS_TIME || this._remains.length > 5)) {
      for (const e of this._remains.shift().entities) {
        this.effects?.straw(e.position, 7);
        e.destroy();
      }
    }
    this._wait -= dt;
    if (!this.spawning || this._wait > 0 || this.alive.size >= this.target || this.hero.fallen) return;
    this._wait = 1.4;
    this._arrive();
  }

  _arrive() {
    const p = this.hero.body.position, v = this.hero.body.velocity, moving = Math.hypot(v.x, v.z) > 6;
    // Ahead of a player on the move, all around one who stands still.
    const bearing = moving ? Math.atan2(v.x, v.z) + (Math.random() - 0.5) * 2.4 : Math.random() * Math.PI * 2;
    const distance = 46 + Math.random() * 38 + (moving ? 20 : 0), group = Math.random() < 0.35 ? 2 : 1;
    const big = this.felled >= 5 && Math.random() < 0.16;
    for (let i = 0; i < (big ? 1 : group); i++) {
      this.spawn({ x: p.x + Math.sin(bearing) * distance + i * 2.5, z: p.z + Math.cos(bearing) * distance + i * 1.5 }, big ? 1.45 : 0.94 + Math.random() * 0.14);
    }
  }
}
