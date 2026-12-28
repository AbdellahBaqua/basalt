// What the fight during a race looks like: the weapons in the player's hands, on the course, and whatever flies between riders.
import { Component, Geometry, Material, MeshRenderer, ParticleEmitter, Vec3, clamp, lerp } from '../../../src/index.js';
import * as looks from '../looks.js';
import { dress, sounds } from '../effects.js';
import { Hands } from '../hands.js';
import { PARRY, PAUSE, SHOTS } from './rules.js';

const GUNS = ['sniper', 'bazooka'];

/** The sword everyone has, and a weapon from the course. */
export class RaceHands extends Hands {
  holding = 'sword';
  /** The weapon from the course, `{ kind, shots }`, or null. Only the server gives and takes it. */
  item = null;
  /** Called with the kind, the place and the direction of a shot. False if it can't be fired. */
  onFire = null;
  /** Called during a swing with a set of everyone it has struck. True if there was someone new. */
  onCut = null;
  _stow = 0;

  get slots() { return ['sword', this.item?.kind]; }
  get shots() { return this.item?.shots ?? 0; }
  get most() { return SHOTS[this.holding] ?? 0; }
  get sighted() { return this.holding === 'sniper'; }
  get zoom() { return this.holding === 'sniper' ? 17 : 40; }
  get scoped() { return this.holding === 'sniper' && this.aim > 0.8; }
  get free() { return this.aiming && this.holding !== 'sword'; }

  onAttach() {
    super.onAttach();
    for (const kind of GUNS) this[kind] = dress(this.scene.create({ parent: this.right }), [...looks[kind].hand, ...looks[kind].body], { castShadow: false });
  }

  /** Takes in what this player carries by now. Something new goes right into the hands, unless they are busy with the sword. */
  carry(item) {
    const before = this.item?.kind;
    this.item = item;
    if (item && item.kind !== before && (this.holding !== 'sword' || !(this._swing || this.guard))) this.take(item.kind);
    // An empty one is put away after the recoil.
    if (!item && before) this._stow = 0.5;
  }

  take(weapon) { if (this.slots.includes(weapon) && weapon) super.take(weapon); }
  reload() {}
  smoke() {}

  attack() {
    const { holding: kind, eyes, effects, audio } = this;
    if (kind === 'sword') { super.attack(); return; }
    if (this.busy || !this.item || this._sinceShot < PAUSE / 1000) return;
    const from = eyes.entity.position.clone(), aim = eyes.entity.forward(), loose = kind === 'sniper' ? 0.03 * (1 - this.aim) : 0;
    aim.add({ x: (Math.random() - 0.5) * loose, y: (Math.random() - 0.5) * loose, z: (Math.random() - 0.5) * loose }).normalize();
    this._sinceShot = 0;
    if (this.onFire?.(kind, from, aim) === false) { sounds.empty(audio); return; }
    if (!this.scoped) effects.muzzle(this._point(this[kind], looks[kind].muzzle), aim);
    if (kind === 'sniper') sounds.snipe(audio);
    else sounds.launch(audio);
    this._recoil = 1;
    eyes.kick(this.scoped ? 0.02 : 0.05);
    eyes.shake(0.3);
  }

  /** Whether the sword turns an attack of this kind aside right now. */
  parries(kind) {
    const { guard } = this;
    if (!guard?.sharp || guard.t > PARRY[kind]) return false;
    this._turnAside(this.eyes.entity.forward());
    return true;
  }

  _cut(swing, u) {
    swing.last = u;
    if (!this.onCut?.(swing.struck)) return;
    sounds.slash(this.audio);
    this.eyes.shake(0.25);
  }

  onLateUpdate(dt) {
    this._stow -= dt;
    if (this.holding !== 'sword' && this.holding !== this.item?.kind && !this._next && this._stow <= 0) this.take('sword');
    super.onLateUpdate(dt);
    const { holding, aim, _recoil: r } = this;
    this.sniper.active = holding === 'sniper' && !this.scoped;
    this.bazooka.active = holding === 'bazooka';
    this.sniper.position.set(lerp(0.17, 0, aim), lerp(-0.23, -looks.sniper.sight, aim) + r * 0.012, lerp(-0.36, -0.22, aim) + r * 0.09);
    this.sniper.rotation.setEuler(r * 0.12, lerp(0.05, 0, aim), 0);
    this.bazooka.position.set(0.2, -0.27 + r * 0.03, -0.38 + r * 0.14);
    this.bazooka.rotation.setEuler(0.03 + r * 0.2, 0.05, 0);
  }
}

// ---- On the course ----

/** Light that fades upward, so that a weapon can be seen from far off. */
const beam = (glow) => new Material({
  matte: true, transparent: true, doubleSided: true, color: '#000000', uniforms: { uGlow: glow },
  surface: `
    float up = s.local.y / ${BEAM.toFixed(1)} + 0.5;
    s.emissive = uGlow * 1.5;
    s.alpha = 0.4 * (1.0 - up) * (1.0 - up);`,
});
const BEAM = 13, SHOWN = 330;
const beamShape = Geometry.cylinder(0.42, 0.42, BEAM, 18);
const beams = { sniper: beam([0.3, 0.72, 1]), bazooka: beam([1, 0.42, 0.12]) };

/** Shows the weapons that lie on the course, each turning in a beam of light: blue for a sniper, orange for a bazooka. */
export class Pickups extends Component {
  battle = null;
  items = [];
  focus = null;
  _shown = new Map();

  onUpdate() {
    const { x, z } = this.focus.position, t = this.scene.time;
    for (const { id, kind, position: p } of this.items) {
      const on = Math.hypot(p.x - x, p.z - z) < SHOWN && !this.battle.isGone(id);
      let e = this._shown.get(id);
      if (!e && on) this._shown.set(id, e = this._build(kind, p));
      if (!e) continue;
      e.root.active = on;
      e.model.rotation.setEuler(0.25, t * 1.7 + id, 0);
      e.model.position.y = Math.sin(t * 2 + id) * 0.12;
    }
  }

  _build(kind, position) {
    const root = this.scene.create({ parent: this.entity, position });
    this.scene.create({ parent: root, position: [0, BEAM / 2 - 1, 0], components: [new MeshRenderer({ geometry: beamShape, material: beams[kind], castShadow: false, receiveShadow: false })] });
    return { root, model: dress(this.scene.create({ parent: root, scale: 1.7 }), looks[kind].body, { castShadow: false }) };
  }
}

// ---- In the air ----

const streakShape = Geometry.box([0.05, 0.05, 1]), STREAK = 7;

/** Draws the attacks on their way and what comes of them. All sides see the same rocket, each where it sees the riders. */
export class Volley extends Component {
  battle = null;
  effects = null;
  _flying = new Map();

  onAttach() {
    const make = (options) => this.scene.create({ parent: this.entity, components: [new ParticleEmitter({ rate: 0, ...options })] }).get(ParticleEmitter);
    this._trail = make({ max: 500, life: [0.5, 1.1], speed: [0.2, 0.9], size: [0.12, 0.22], endSize: 3.2, spread: 0.6, gravity: [0, 0.5, 0], drag: 2, startColor: '#d9d5ca', endColor: '#8f8d86', additive: false, opacity: 0.35 });
    this._jet = make({ max: 120, life: [0.05, 0.12], speed: [1, 3], size: [0.1, 0.22], endSize: 0.4, spread: 0.3, startColor: '#ffe0a0', endColor: '#ff6a1c', intensity: 5 });
    this._fire = make({ max: 260, life: [0.2, 0.55], speed: [2, 9], size: [0.25, 0.6], endSize: 1.8, spread: 1, drag: 3, startColor: '#ffd58a', endColor: '#e0380c', intensity: 4 });
    this._smoke = make({ max: 200, life: [0.8, 1.9], speed: [1, 4], size: [0.4, 0.8], endSize: 3, spread: 1, gravity: [0, 0.8, 0], drag: 2.2, startColor: '#4a463e', endColor: '#7d786d', additive: false, opacity: 0.4 });
  }

  get audio() { return this.engine?.audio; }

  /** An attack begins. */
  launch(shot) {
    const { battle } = this, { kind, by } = shot, start = battle.placeOf(by);
    if (!start || kind === 'sword') return;
    const from = start.clone().add({ x: 0, y: 0.45, z: 0 }), rocket = kind === 'bazooka';
    // One's own shots have made their noise already.
    if (by !== battle.id) (rocket ? sounds.launch : sounds.snipe)(this.audio, from);
    const entity = rocket ? dress(this.scene.create({ position: from }), looks.rocket)
      : this.scene.create({ position: from, scale: [1, 1, STREAK], components: [new MeshRenderer({ geometry: streakShape, material: looks.tracer, castShadow: false, receiveShadow: false })] });
    this._flying.set(shot.n, { shot, entity, from });
  }

  onUpdate(dt) {
    const { battle, _flying: flying } = this, clock = battle.clock();
    for (const [n, f] of flying) {
      const { shot, entity, from } = f, goal = shot.at === null ? shot.to && Vec3.from(shot.to) : battle.placeOf(shot.at);
      if (!battle.shots.has(n) || !goal) { entity.destroy(); flying.delete(n); continue; }
      const u = clamp((clock - shot.heard) / Math.max(1, shot.lands - shot.heard), 0, 1);
      to.copy(from).lerp(goal, shot.kind === 'bazooka' ? u ** 1.25 : u);
      if (shot.kind === 'bazooka') {
        // Up and over whatever is in between, and down on the rider.
        to.y += Math.sin(u * Math.PI) * Math.min(7, 1.5 + from.distanceTo(goal) * 0.06);
        to.y = Math.max(to.y, this.scene.terrain.heightAt(to.x, to.z) + 1.1);
      }
      way.copy(to).sub(entity.position);
      if (way.lengthSq() > 1e-6) entity.lookAt(way.normalize().add(to));
      entity.position.copy(to);
      if (shot.kind !== 'bazooka') continue;
      back.copy(entity.forward()).negate();
      to.addScaled(back, 0.35);
      this._jet.direction.copy(back);
      this._jet.burst(2, to);
      f.owed = (f.owed ?? 0) + dt * 70;
      for (; f.owed >= 1; f.owed--) this._trail.burst(1, to);
      if (shot.at !== battle.id) this.effects.light(to, 3, 20);
    }
  }

  /** An attack is over. */
  land({ n, at, to: end, kind }, how) {
    const { battle, effects, audio } = this, mine = at === battle.id, place = at === null ? end && Vec3.from(end) : battle.placeOf(at)?.clone();
    const rocket = this._flying.get(n)?.entity;
    this._flying.delete(n);
    if (!place) { rocket?.destroy(); return; }
    // In front of one's own eyes rather than inside them.
    if (mine) place.addScaled(battle.game.eyes.entity.forward(), 2.4);
    const where = mine ? undefined : place;
    if (kind === 'bazooka' && how === 'parried') {
      this._deflect(rocket, place);
      if (!mine) { effects.sparks(place, UP, 20); sounds.parry(audio); }
      return;
    }
    rocket?.destroy();
    if (kind === 'bazooka') this.explode(place, how === 'hit' ? 1 : 0.4, where);
    else if (how === 'parried') { if (!mine) { effects.sparks(place, UP, 24); sounds.ricochet(audio, place); } }
    else if (at === null) { effects.dirt(place); sounds.dirt(audio, place); }
    else if (how === 'hit') { effects.straw(place, 14); sounds.thud(audio, where); }
  }

  /** Knocked away by a sword, the rocket spins up into the sky and goes off there. */
  _deflect(rocket, from) {
    if (!rocket) return;
    const away = new Vec3(Math.random() - 0.5, 0, Math.random() - 0.5).normalize().scale(9), spin = rocket.rotation.clone();
    this.scene.tween(0.75, (t) => {
      rocket.position.copy(from).addScaled(away, t);
      rocket.position.y += t * 15;
      rocket.rotation.setEuler(t * 14, t * 9, 0).multiply(spin);
      this._trail.burst(1, rocket.position);
    }, { onDone: () => { this.explode(rocket.position.clone(), 0.6, rocket.position.clone()); rocket.destroy(); } });
  }

  explode(at, size, heardAt) {
    this._fire.burst(Math.round(60 * size), at);
    this._smoke.burst(Math.round(34 * size), at);
    this.effects.sparks(at, UP, Math.round(40 * size));
    this.effects.light(at, 40 * size, 7);
    sounds.explode(this.audio, heardAt, size);
  }

  onDetach() { for (const { entity } of this._flying.values()) entity.destroy(); }
}

const UP = new Vec3(0, 1, 0), to = new Vec3(), way = new Vec3(), back = new Vec3();
