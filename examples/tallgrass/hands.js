import {
  Component, Material, Geometry, MeshRenderer, ParticleEmitter, Quat, RigidBody, Shapes, Vec3, clamp, color, damp, lerp, smoothstep,
} from '../../src/index.js';
import * as looks from './looks.js';
import { WIND } from './looks.js';
import { LAYER } from './land.js';
import { dress, sounds } from './effects.js';
import { Strawman } from './strawman.js';
import { BRANDS } from './shop.js';

const MAGAZINE = 12;
const SHOT_PAUSE = 0.14;
const RELOAD_TIME = 1.35;
const BULLET_DAMAGE = 36;
const HEAD_BONUS = 3;

const SWING_TIME = 0.42;
const SWORD_DAMAGE = 52;
const REACH = [0.9, 1.55, 2.2];
/** Half as wide as the way the blade clears, in meters. */
const SWEEP = 0.5;

/** A blow that lands this soon after the sword goes up is parried; later, the sword only takes the edge off. */
const PARRY_TIME = 0.3;
/** Seconds between two raises that can parry, so that hammering the button is no use. */
const PARRY_REST = 0.5;
const BLOCKED = 0.5;

const HIP = [0.15, -0.205, -0.4];
const SIGHTS = [0, -0.1155, -0.3];
const SWORD_REST = { position: new Vec3(0.25, -0.27, -0.5), rotation: Quat.from([-38, 8, 24]) };
/** Across the view, edge out, low enough to see over. */
const SWORD_GUARD = { position: new Vec3(0.23, -0.21, -0.5), rotation: Quat.from([-16, 10, 47]) };
const LEFT_REST = { position: new Vec3(-0.215, -0.235, -0.42), rotation: Quat.from([-8, -30, 20]) };
const LEFT_MOUTH = { position: new Vec3(-0.03, -0.155, -0.15), rotation: Quat.from([6, 2, 4]) };
const LEFT_AWAY = { position: new Vec3(-0.26, -0.55, -0.35), rotation: Quat.from([-30, -20, 10]) };

/** Everything held in front of the camera: a pistol or a sword in the right hand, a cigarette in the left. */
export class Hands extends Component {
  hero = null;
  eyes = null;
  effects = null;
  /** Called with `{ killed, head }` when an attack lands. */
  onHit = null;
  onEmpty = null;
  /** Called with the strawman whose blow was parried. */
  onParry = null;

  holding = 'pistol';
  rounds = MAGAZINE;
  aiming = false;
  inhaling = false;
  /** 0 at the hip, 1 looking down the sights. */
  aim = 0;
  /** null, or how long the sword has been up and whether that can parry: `{ t, sharp }`. */
  guard = null;

  _raise = 0;
  _next = null;
  _sinceShot = 1;
  _recoil = 0;
  _reload = null;
  _swing = null;
  _side = 1;
  _sinceRaise = 1;
  _cover = 0;
  _clash = 0;
  _sway = new Vec3();

  /** null, or `{ stage: 'lighting' | 'lit', t, left, lift, drag, exhale }`. */
  smoking = null;
  /** What the next cigarette will be: an entry of BRANDS. */
  brand = BRANDS[0];
  _hideLeft = 1;

  onAttach() {
    this.hero.defend = (attacker) => this._defend(attacker);
    const s = this.scene, part = (parent, meshes = []) => dress(s.create({ parent }), meshes, { castShadow: false });
    this.right = part(this.entity);

    this.pistol = part(this.right, [...looks.pistol.hand, ...looks.pistol.body]);
    this.slide = part(this.pistol, looks.pistol.slide);
    this.magazine = part(this.pistol, [{ geometry: looks.magazineShape, material: looks.gunmetal }]);

    this.sword = part(this.right, [...looks.sword.hand, ...looks.sword.body]);
    this.slashArc = s.create({ parent: this.entity, components: [new MeshRenderer({ geometry: slashShape, material: slashLook, castShadow: false, receiveShadow: false })] });

    this.left = part(this.entity, looks.smokingHand);
    this.lighter = part(this.entity, [looks.lighter]);
    this.flame = part(this.lighter, [{ geometry: looks.flameShape, material: looks.flame }]);
    this.cigarette = part(this.entity, [looks.cigarette.filter]);
    this.paper = part(this.cigarette, [looks.cigarette.paper]);
    this.ember = part(this.cigarette, [looks.cigarette.ember]);

    const smoke = (options) => s.create({ components: [new ParticleEmitter({ rate: 0, additive: false, startColor: '#c9ccd0', ...options })] });
    this.wisp = smoke({ max: 90, life: [1.1, 2.1], speed: [0.05, 0.12], size: [0.008, 0.014], endSize: 9, spread: 0.2, gravity: [WIND[0] * 0.12, 0.16, WIND[1] * 0.12], opacity: 0.3, inheritVelocity: 0.75, drag: 0.8 });
    this.plume = smoke({ max: 160, life: [1.2, 3], speed: [0.9, 2.6], size: [0.025, 0.06], endSize: 12, spread: 0.2, gravity: [WIND[0] * 0.35, 0.12, WIND[1] * 0.35], drag: 1.3, opacity: 0.085, inheritVelocity: 0.9 });
  }

  get audio() { return this.engine?.audio; }
  get busy() { return this.hero.fallen || this._next !== null || this._raise < 0.7; }

  // What a race does differently: see race/weapons.js.
  /** The weapons at hand, in the order of their number keys. */
  get slots() { return ['pistol', 'sword']; }
  /** Shots left in the weapon, and how many it holds. */
  get shots() { return this.rounds; }
  get most() { return MAGAZINE; }
  /** Whether the weapon has something to look through, and the field of view when doing so. */
  get sighted() { return this.holding === 'pistol'; }
  get zoom() { return 40; }
  get scoped() { return false; }
  /** Whether the player looks around without steering a glide. */
  get free() { return false; }

  take(weapon) {
    if (weapon === (this._next ?? this.holding) || this._swing || this.hero.fallen) return;
    this._next = weapon;
    this._reload = null;
  }

  attack() {
    if (this.busy) return;
    if (this.holding === 'sword') this._startSwing();
    else this._shoot();
  }

  reload() {
    if (this.busy || this.holding !== 'pistol' || this._reload || this.rounds === MAGAZINE) return;
    this._reload = { t: 0, dropped: false, loaded: false };
  }

  // ---- Pistol ----

  _shoot() {
    if (this._reload || this._sinceShot < SHOT_PAUSE) return;
    if (this.rounds === 0) {
      sounds.empty(this.audio);
      this.onEmpty?.();
      this.reload();
      return;
    }
    this.rounds--;
    this._sinceShot = 0;
    const { hero, eyes, effects, scene } = this, from = eyes.entity.position.clone(), aim = eyes.entity.forward();
    const loose = lerp(0.011 + Math.min(hero.speedOverGround, 12) * 0.0011, 0.0012, this.aim) + this._recoil * 0.012;
    aim.add(random3().scale(loose)).normalize();

    const muzzle = this._point(this.pistol, looks.pistol.muzzle);
    effects.muzzle(muzzle, aim);
    sounds.shot(this.audio);
    this._recoil = 1;
    eyes.kick(lerp(0.028, 0.016, this.aim));
    this._ejectCasing();
    for (const s of scene.query(Strawman)) s.hear(from, 60);

    const hit = scene.physics.raycast(from, aim, 400, { mask: LAYER.WORLD | LAYER.ENEMY | LAYER.REMAINS });
    this._trace(muzzle, hit ? hit.point : from.clone().addScaled(aim, 200));
    if (!hit) return;
    const target = hit.body.userData?.entity?.get(Strawman), back = aim.clone().negate();
    if (target) {
      const head = hit.shape === target.headShape;
      const killed = target.hurt({ damage: BULLET_DAMAGE * (head ? HEAD_BONUS : 1), point: hit.point, impulse: aim.clone().scale(head ? 90 : 130), head });
      sounds.thud(this.audio, hit.point);
      this.onHit?.({ killed, head });
    } else if (hit.body.isDynamic) {
      hit.body.applyImpulse(aim.clone().scale(14), hit.point);
      effects.straw(hit.point, 10, back);
      sounds.thud(this.audio, hit.point);
    } else if (hit.body.userData?.entity?.name === 'Ground') {
      effects.dirt(hit.point, hit.normal);
      sounds.dirt(this.audio, hit.point);
    } else {
      effects.sparks(hit.point, hit.normal);
      sounds.ricochet(this.audio, hit.point);
    }
  }

  /** A streak from the muzzle to whatever was hit, gone within a few frames. */
  _trace(from, to) {
    const length = from.distanceTo(to), streak = this.scene.create({
      position: from.clone().lerp(to, 0.5), scale: [1, 1, length],
      components: [new MeshRenderer({ geometry: tracerShape, material: looks.tracer, castShadow: false, receiveShadow: false })],
    });
    streak.lookAt(to);
    this.scene.tween(0.07, (t) => streak.scale.set(1 - t, 1 - t, length), { onDone: () => streak.destroy() });
  }

  _ejectCasing() {
    const { entity } = this.eyes, right = entity.right(), up = entity.up();
    const velocity = this.hero.body.velocity.clone().addScaled(right, 1.6 + Math.random()).addScaled(up, 1.7 + Math.random() * 0.8).add(random3().scale(0.3));
    this._throw(this._point(this.pistol, looks.pistol.port), velocity, [{ geometry: looks.casingShape, material: looks.brass }], Shapes.capsule(0.007, 0.026, debris), 0.02);
  }

  /** Turns a small object loose in the world for a few seconds. */
  _throw(position, velocity, meshes, shape, mass, seconds = 5) {
    const e = this.scene.create({
      position, rotation: this.eyes.entity.rotation,
      components: [new RigidBody({ shape, mass, velocity, angularVelocity: random3().scale(22), angularDamping: 0.6 })],
    });
    dress(e, meshes, { castShadow: false });
    this.scene.after(seconds, () => e.destroy());
    return e;
  }

  _point(entity, local) { return Vec3.from(local).applyMat4(entity.refreshWorldMatrix()); }

  // ---- Sword ----

  _startSwing() {
    if (this._swing) { this._swing.again = this._swing.t > SWING_TIME * 0.45; return; }
    this._swing = { t: 0, side: this._side, last: 0, struck: new Set(), again: false, guarding: this.aiming };
    this._side = -this._side;
    sounds.swing(this.audio);
    // Step into it.
    if (this.hero.grounded && !this.hero.gliding) this.hero.body.velocity.addScaled(this.eyes.entity.forward().scale(1), 1.6);
  }

  /**
   * Where the blade is during a swing, in camera space: a direction from the body outward.
   * `u` runs from 0 to 1; the cut goes down and across.
   */
  _bladeAt(u, side, out) {
    const angle = lerp(1.35, -1.45, u) * side, tilt = lerp(0.42, -0.42, u);
    return out.set(Math.sin(angle) * Math.cos(tilt), Math.sin(tilt), -Math.cos(angle) * Math.cos(tilt));
  }

  /** Holds the sword up while the aim button is down. A cut comes first, and the sword goes back up after it. */
  _updateGuard(dt) {
    const swing = this._swing;
    this._sinceRaise += dt;
    // Pressed after the blade has passed, the button cuts the follow-through short. Held all along, it can't: that would make for faster cuts.
    const cutting = swing && (swing.guarding || swing.t < SWING_TIME * 0.62);
    if (!this.aiming || this.holding !== 'sword' || this.busy || cutting) { this.guard = null; return; }
    if (this.guard) { this.guard.t += dt; return; }
    this._swing = null;
    this.guard = { t: 0, sharp: this._sinceRaise > PARRY_REST };
    this._sinceRaise = 0;
    sounds.raise(this.audio);
  }

  /** How much of a blow gets past the sword, 0 to 1. */
  _defend(attacker) {
    const { guard, hero, eyes, effects } = this, toward = attacker.body.position.clone().sub(hero.body.position);
    toward.y = 0;
    toward.normalize();
    if (!guard || toward.x * -Math.sin(eyes.yaw) + toward.z * -Math.cos(eyes.yaw) < 0.4) return 1;
    if (!guard.sharp || guard.t > PARRY_TIME) {
      this._clash = 1;
      effects.glints(this._point(this.sword, [0, 0.5, 0]), toward, 12);
      sounds.block(this.audio);
      return BLOCKED;
    }
    this._turnAside(toward);
    attacker.reel(toward);
    this.onParry?.(attacker);
    return 0;
  }

  /** The sword parries a blow from a direction. */
  _turnAside(toward) {
    const at = this._point(this.sword, [0, 0.5, 0]);
    this._clash = 1;
    this.effects.glints(at, toward, 45);
    this.effects.light(at, 7, 13);
    sounds.parry(this.audio);
    // Good for another one right away: attacks often come in twos.
    this.guard.t = 0;
    this._sinceRaise = PARRY_REST + 1;
  }

  /** Checks the space the blade passed through since the last frame, so a fast swing can't skip anyone. */
  _cut(swing, u) {
    const { hero, eyes, scene } = this, from = eyes.entity.position, turn = eyes.entity.rotation;
    const steps = Math.max(1, Math.ceil((u - swing.last) / 0.07));
    for (let i = 1; i <= steps; i++) {
      const at = lerp(swing.last, u, i / steps);
      this._bladeAt(at, swing.side, dir).applyQuat(turn);
      // The cut travels the way the blade is moving at this moment.
      this._bladeAt(at + 0.05, swing.side, across).applyQuat(turn).sub(dir).normalize();
      for (const reach of REACH) {
        const p = from.clone().addScaled(dir, reach);
        for (const body of scene.physics.overlapSphere(p, SWEEP, { mask: LAYER.ENEMY | LAYER.REMAINS })) {
          if (swing.struck.has(body)) continue;
          swing.struck.add(body);
          const enemy = body.userData?.entity?.get(Strawman), aim = eyes.entity.forward();
          const push = across.clone().scale(0.75).addScaled(aim, 0.7).add({ x: 0, y: 0.22, z: 0 }).normalize();
          if (!enemy) {
            body.applyImpulse(push.scale(Math.min(body.mass * 5, 45)), p);
            this.effects.straw(p, 8, push);
            continue;
          }
          // Speed counts: a cut at the end of a long slope hits far harder.
          const rush = Math.max(0, tmp.copy(hero.body.velocity).sub(body.velocity).dot(aim));
          const head = p.y > body.position.y + 0.62 * enemy.size;
          const killed = enemy.hurt({ damage: SWORD_DAMAGE * (1 + rush * 0.07), point: p, impulse: push.scale(230 + rush * 22), head, cut: true });
          sounds.slash(this.audio, p);
          eyes.shake(0.25);
          this.onHit?.({ killed, head: false });
        }
      }
    }
    swing.last = u;
  }

  // ---- Cigarette ----

  smoke() {
    if (this.hero.fallen || this.smoking) return;
    const b = this.brand, wisp = this.wisp.get(ParticleEmitter), plume = this.plume.get(ParticleEmitter);
    looks.cigarette.paper.material.setColor(b.paper);
    looks.cigarette.filter.material.setColor(b.tip ?? b.paper);
    for (const e of [wisp, plume]) e.startColor = e.endColor = color(b.smoke);
    wisp.opacity = 0.3 * Math.min(b.thick, 1.5);
    plume.opacity = 0.085 * b.thick;
    this.smoking = { brand: b, stage: 'lighting', t: 0, left: 1, lift: 0, drag: 0, exhale: 0, clicked: false, shut: false, glow: 0 };
  }

  _updateSmoke(dt) {
    const s = this.smoking, { eyes } = this;
    const wisp = this.wisp.get(ParticleEmitter), plume = this.plume.get(ParticleEmitter);
    wisp.rate = plume.rate = 0;
    this.lighter.active = this.flame.active = false;
    this.cigarette.active = s !== null;
    this._hideLeft = damp(this._hideLeft, s && !this._reload ? 0 : 1, 9, dt);
    this.left.active = this._hideLeft < 0.97;
    if (!s) { this._place(this.left, LEFT_REST, LEFT_AWAY, this._hideLeft); return; }
    s.t += dt;

    // How far the hand is raised to the mouth.
    let want = 0;
    if (s.stage === 'lighting') {
      want = s.t < 1.25 ? 1 : 0;
      this._light(s);
      if (s.t > 1.5) { s.stage = 'lit'; s.drag = 0.9; }
    } else {
      const dragging = this.inhaling && s.exhale <= 0 && s.left > 0.24 && !this._reload;
      want = dragging ? 1 : 0;
      if (dragging && s.lift > 0.85) {
        if (s.drag === 0) sounds.inhale(this.audio);
        s.drag = Math.min(2.4, s.drag + dt);
        s.left -= 0.11 * s.brand.burn * dt;
      } else if (!dragging && s.drag > 0) {
        if (s.lift < 0.45) {
          s.exhale = 0.5 + s.drag * 0.55;
          s.drag = 0;
          sounds.exhale(this.audio);
        }
      }
      s.left -= 0.006 * s.brand.burn * dt;
    }
    s.lift = damp(s.lift, want, 9, dt);
    const e = smoothstep(0, 1, s.lift);
    this._place(this.left, LEFT_REST, LEFT_MOUTH, e);
    if (this._hideLeft > 0.02) this._place(this.left, this.left, LEFT_AWAY, this._hideLeft);

    // Between the lips while it is being lit, between the fingers after that.
    if (s.stage === 'lighting') {
      this.left.active = false;
      this.cigarette.position.set(0.004, lerp(-0.2, -0.079, e), -0.088);
      this.cigarette.rotation.setEuler(0.1, 0.05, 0);
    } else {
      this.cigarette.position.set(0, 0.092, -0.034).applyQuat(this.left.rotation).add(this.left.position);
      this.cigarette.rotation.copy(this.left.rotation).multiply(fingers);
    }
    const length = looks.cigarette.length * s.brand.length * s.left;
    this.cigarette.scale.set(s.brand.width, s.brand.width, 1);
    this.paper.scale.set(1, 1, length);
    this.ember.position.set(0, 0, -length);

    const inhaling = s.stage === 'lit' && s.lift > 0.85 && s.drag > 0 && this.inhaling;
    s.glow = damp(s.glow, inhaling ? 1 : 0.16, 6, dt);
    looks.ember.emissiveIntensity = s.stage === 'lighting' && s.t < 0.75 ? 0 : 1.5 + 26 * s.glow;

    this.wisp.position.copy(this._point(this.ember, [0, 0, 0]));
    if (looks.ember.emissiveIntensity > 0) wisp.rate = 22;
    this.plume.position.copy(this._point(eyes.entity, [0, -0.085, -0.13]));
    plume.direction.copy(eyes.entity.forward()).add({ x: 0, y: -0.06, z: 0 }).normalize();
    if (s.exhale > 0) {
      s.exhale -= dt;
      plume.rate = 62;
    }
    if (s.stage === 'lit' && s.left < 0.22 && s.exhale <= 0 && s.lift < 0.2) this._flick();
  }

  _light(s) {
    const up = smoothstep(0.12, 0.42, s.t) * (1 - smoothstep(1, 1.35, s.t));
    this.lighter.active = up > 0.01;
    this.lighter.position.set(lerp(-0.12, -0.012, up), lerp(-0.34, -0.118, up), -0.165);
    this.lighter.rotation.setEuler(0.1, 0.5, 0.1);
    const burning = s.t > 0.45 && s.t < 1;
    this.flame.active = burning;
    if (burning) {
      if (!s.clicked) { s.clicked = true; sounds.lighter(this.audio); }
      this.flame.scale.set(1, 1 + 0.25 * Math.sin(this.scene.time * 47) * Math.sin(this.scene.time * 31), 1);
      this.effects.light(this._point(this.flame, [0, 0.05, 0]), 0.28, 9);
    }
    if (s.t > 1.05 && !s.shut) { s.shut = true; sounds.lighterShut(this.audio); }
  }

  /** Done: the stub is flicked away and lands somewhere in the grass. */
  _flick() {
    const aim = this.eyes.entity.forward();
    const velocity = this.hero.body.velocity.clone().addScaled(aim, 5).addScaled(this.eyes.entity.right(), -1.6).add({ x: 0, y: 2.2, z: 0 });
    this._throw(this._point(this.ember, [0, 0, 0]), velocity, [looks.cigarette.filter, looks.cigarette.ember], Shapes.capsule(0.006, 0.03, debris), 0.02, 4);
    this.smoking = null;
  }

  // ---- Posing ----

  _place(entity, a, b, t) {
    entity.position.lerpVectors(a.position, b.position, t);
    entity.rotation.slerpQuats(a.rotation, b.rotation, t);
  }

  onLateUpdate(dt) {
    const { eyes, hero } = this, pistol = this.holding === 'pistol';
    this._sinceShot += dt;
    this._recoil = damp(this._recoil, 0, 11, dt);
    this.aim = damp(this.aim, this.aiming && this.sighted && !this._reload && !this.busy ? 1 : 0, 13, dt);

    // Swap weapons once the current one is out of sight.
    const lowered = this._next !== null || hero.fallen;
    this._raise = clamp(this._raise + (lowered ? -dt : dt) * 5.5, 0, 1);
    if (this._next && this._raise === 0) {
      this.holding = this._next;
      this._next = null;
      if (this.holding === 'sword') sounds.draw(this.audio);
      else sounds.magazineIn(this.audio);
    }
    this.pistol.active = this.holding === 'pistol';
    this.sword.active = this.holding === 'sword';

    // Hands trail behind the view a little, and rock with each step.
    this._yaw ??= eyes.yaw;
    this._pitch ??= eyes.pitch;
    const steady = 1 - 0.85 * this.aim, step = eyes.stride * Math.PI, m = eyes.motion * steady;
    sway.set(clamp((eyes.yaw - this._yaw) * 0.35, -0.05, 0.05), clamp((this._pitch - eyes.pitch) * 0.3, -0.04, 0.04), 0);
    this._yaw = eyes.yaw;
    this._pitch = eyes.pitch;
    this._sway.x = damp(this._sway.x, sway.x, 9, dt);
    this._sway.y = damp(this._sway.y, sway.y, 9, dt);
    const lift = 1 - Math.sin(this._raise * (Math.PI / 2));
    this.right.position.set(
      this._sway.x + Math.sin(step) * 0.011 * eyes.walking * m,
      this._sway.y - Math.abs(Math.cos(step)) * 0.012 * eyes.walking * m - lift * 0.42 - clamp(eyes._dip, -0.3, 0.1) * 0.15 + Math.sin(this.scene.time * 1.6) * 0.0022 * m,
      0,
    );
    this.right.rotation.setEuler(-lift * 0.9, 0, this._sway.x * -1.2);

    if (pistol) this._posePistol(dt);
    this._updateGuard(dt);
    this._poseSword(dt);
    this._updateSmoke(dt);
  }

  _posePistol(dt) {
    const p = this.pistol, r = this._recoil;
    let tilt = 0, drop = 0;
    this.magazine.active = true;
    this.magazine.position.set(0, -0.012, 0.012);
    this.magazine.rotation.copy(gripTilt);
    if (this._reload) {
      const reload = this._reload;
      reload.t += dt / RELOAD_TIME;
      const t = reload.t;
      tilt = smoothstep(0, 0.18, t) * (1 - smoothstep(0.78, 1, t));
      drop = 0.02 * Math.sin(smoothstep(0.55, 0.72, t) * Math.PI);
      if (t > 0.2 && !reload.dropped) {
        reload.dropped = true;
        sounds.magazineOut(this.audio);
        const down = this.eyes.entity.up().negate();
        this._throw(this._point(this.magazine, [0, -0.06, 0]), this.hero.body.velocity.clone().addScaled(down, 1.4), [{ geometry: looks.magazineShape, material: looks.gunmetal }], Shapes.box([0.024, 0.1, 0.036], debris), 0.1);
      }
      this.magazine.active = t < 0.2 || t > 0.42;
      if (t > 0.42) this.magazine.position.y -= 0.22 * (1 - smoothstep(0.42, 0.62, t));
      if (t > 0.62 && !reload.loaded) {
        reload.loaded = true;
        this.rounds = MAGAZINE;
        sounds.magazineIn(this.audio);
      }
      if (t >= 1) this._reload = null;
    }
    p.position.set(...HIP).lerp(Vec3.from(SIGHTS), this.aim);
    p.position.z += r * 0.045;
    p.position.y += r * 0.008 + drop + tilt * 0.05;
    p.position.x -= tilt * 0.04;
    p.rotation.setEuler(r * lerp(0.24, 0.1, this.aim) + tilt * 0.45, lerp(0.035, 0, this.aim) + tilt * 0.25, tilt * -0.75);
    // The slide stays back on an empty magazine.
    const open = this.rounds === 0 && !this._reload?.loaded ? 1 : smoothstep(0.55, 1, r);
    this.slide.position.set(0, 0, open * 0.034);
  }

  _poseSword(dt) {
    const s = this.sword, swing = this._swing;
    this.slashArc.active = false;
    this._cover = damp(this._cover, this.guard ? 1 : 0, this.guard ? 30 : 14, dt);
    this._clash = damp(this._clash, 0, 9, dt);
    // A blow drives the blade back toward the face, and it springs out again.
    this._place(ready, SWORD_REST, SWORD_GUARD, this._cover);
    ready.position.z += 0.07 * this._clash;
    ready.position.y += 0.03 * this._clash;
    ready.rotation.multiply(jarred.setEuler(0.14 * this._clash, 0, 0.16 * this._clash));
    if (!swing) { this._place(s, ready, ready, 0); return; }
    swing.t += dt;
    const t = swing.t / SWING_TIME, u = smoothstep(0.14, 0.62, t), into = smoothstep(0, 0.16, t), out = smoothstep(0.68, 1, t);
    if (t > 0.14 && t < 0.72) this._cut(swing, u);

    // Point the blade outward along the arc, with its edge leading.
    this._bladeAt(u, swing.side, y);
    this._bladeAt(Math.min(1, u + 0.02), swing.side, x).sub(y);
    if (x.lengthSq() < 1e-8) this._bladeAt(1, swing.side, x).sub(this._bladeAt(0.98, swing.side, tmp));
    x.addScaled(y, -x.dot(y)).normalize();
    z.crossVectors(x, y);
    arcPose.rotation.setFromBasis(x, y, z);
    arcPose.position.copy(y).scale(0.4).add({ x: 0.05, y: -0.13, z: -0.06 });
    this._place(s, ready, arcPose, into * (1 - out));

    if (u > 0.02 && u < 1) {
      this.slashArc.active = true;
      this.slashArc.scale.set(swing.side, 1, 1);
      slashLook.uniforms.uEdge = u;
      slashLook.uniforms.uFade = (1 - smoothstep(0.75, 1, u)) * Math.min(1, 0.1 + this.scene.environment.particleLight);
    }
    if (t < 1) return;
    this._swing = null;
    if (swing.again) this._startSwing();
  }

  onDetach() {
    this.wisp.destroy();
    this.plume.destroy();
  }
}

const debris = { layer: LAYER.DEBRIS, mask: LAYER.WORLD, friction: 0.7, restitution: 0.25 };
const gripTilt = Quat.from([14, 0, 0]);
/** The cigarette points up and away from the back of the fingers. */
const fingers = Quat.from([26, 38, 0]);
const arcPose = { position: new Vec3(), rotation: new Quat() };
const ready = { position: new Vec3(), rotation: new Quat() };
const jarred = new Quat();
const [x, y, z, dir, across, tmp, sway] = Array.from({ length: 7 }, () => new Vec3());
const random3 = () => new Vec3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).scale(2);

const tracerShape = Geometry.box([0.012, 0.012, 1]);

/** The bright smear a blade leaves: a curved strip that follows the same path as `_bladeAt`. */
const slashShape = (() => {
  const positions = [], uvs = [], normals = [], indices = [], n = 28, blade = new Vec3();
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    Hands.prototype._bladeAt(u, 1, blade);
    for (const [r, v] of [[0.66, 0], [1.42, 1]]) {
      positions.push(blade.x * r + 0.05, blade.y * r - 0.13, blade.z * r - 0.06);
      normals.push(0, 1, 0);
      uvs.push(u, v);
    }
    if (i < n) indices.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  }
  return new Geometry({ positions, normals, uvs, indices });
})();
const slashLook = new Material({
  matte: true, transparent: true, doubleSided: true, color: '#000000', uniforms: { uEdge: 0, uFade: 1 },
  surface: `
    float behind = uEdge - s.uv.x;
    float trail = behind < 0.0 ? 0.0 : pow(1.0 - clamp(behind / 0.42, 0.0, 1.0), 2.0);
    float glow = trail * smoothstep(0.0, 0.9, s.uv.y) * smoothstep(1.0, 0.93, s.uv.y) * uFade;
    s.emissive = vec3(1.0, 0.96, 0.86) * 1.6;
    s.alpha = glow * 0.4;`,
});
