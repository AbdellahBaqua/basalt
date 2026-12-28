// What a race adds to the field: the other riders, and the finish.
import { Component, Geometry, Material, MeshRenderer, RAD2DEG, Vec3, clamp, damp, lerp } from '../../../src/index.js';
import { Rider } from '../rider.js';
import { Tricks, TRICKS } from '../tricks.js';
import { FLAGS, REPORTS, WEAPONS } from './rules.js';

const KEYS = Object.keys(TRICKS);
/** How far ahead of the last report a rider may be moved on by guessing, in seconds. */
const GUESS = 0.3;
/** Riders this close to the player, in meters, are shown where they are by now. From twice as far on, a moment ago. */
const CLOSE = 20;
/** How many of the last reports tell how late they usually are: 3 seconds of them. */
const RECENT = 3 * REPORTS;

/** What the others need to know about a player. `time` is in milliseconds since the start. */
export function reportOf({ hero, tricks, hands }, time, far) {
  const p = hero.entity.position, v = hero.body.velocity, { trick } = tricks, short = (n) => Math.round(n * 1000) / 1000;
  const flags = (hero.grounded ? FLAGS.grounded : 0) | (tricks._lost > 0 ? FLAGS.noBoard : 0) | (Math.max(0, WEAPONS.indexOf(hands?.holding)) * FLAGS.weapon)
    | (hands?.guard ? FLAGS.guard : 0) | (hands?._swing ? FLAGS.swing : 0);
  return [Math.round(time), p.x, p.y, p.z, v.x, v.y, v.z, hero.yaw, hero.carve, flags, trick ? KEYS.indexOf(trick.key) : -1, trick?.t ?? 0, far].map(short);
}

/** The board of another rider. It shows what was reported and works nothing out itself. */
class Board extends Tricks {
  close = false;
  onFixedUpdate() {}
}

/**
 * Another rider, a moment ago: showing them slightly in the past leaves time for the next report to arrive, so that they
 * move smoothly even when the reports don't.
 */
export class Rival extends Component {
  /** Returns the milliseconds since the start. */
  clock = null;
  color = '#c2492c';
  /** The player on this computer, as an entity. Riders can touch, so close to each other both have to see the same. */
  watcher = null;

  /** Where the rider is shown. */
  position = new Vec3();
  far = 0;

  /** Where they were a moment ago, by the reports, and at which time that was worked out. */
  _at = new Vec3();
  _stamp = 0;

  _reports = [];
  _lates = [];
  /** How late 9 of 10 reports are at most, and how far in the past the rider is shown, in milliseconds. */
  _late = 60;
  _behind = 120;
  /** How fast `_behind` is changing, in milliseconds per second. */
  _drift = 0;
  /** The report that the last guess started from, and what is left of the way from there to where the rider really was. */
  _guess = null;
  _off = new Vec3();

  onAttach() {
    this.hero = {
      entity: { position: this.position }, body: { velocity: new Vec3() }, yaw: 0, grounded: true, gliding: true, carve: 0, fallen: false,
      get speedOverGround() { return Math.hypot(this.body.velocity.x, this.body.velocity.z); },
      weapon: 'sword', guarding: false, swinging: false,
    };
    const { hero } = this, eyes = { yaw: 0, entity: { position: this.position } };
    this.eyes = eyes;
    this.tricks = this.entity.add(new Board({ hero, eyes }));
    this.body = this.scene.create({ name: 'Rider', components: [new Rider({ hero, eyes, tricks: this.tricks, color: this.color })] });
  }

  onDetach() { this.body.destroy(); }

  /** Someone who is too close is hidden, so that nobody sees a rider from the inside. */
  set hidden(on) { this.body.active = this.hero.gliding = !on; }

  /** Where the rider probably is by now, while the reports are from a moment ago. */
  now(out) {
    const since = this.clock() - this._stamp;
    return out.copy(this._at).addScaled(this.hero.body.velocity, (Math.min(this._behind, 300) + (since > 0 ? Math.min(since, 100) : 0)) / 1000);
  }

  /** False once nothing was heard from the rider for a while. */
  get solid() {
    const last = this._reports.at(-1);
    return !last || this.clock() - last[0] < 1500;
  }

  /** Puts the rider somewhere until the first report comes in. */
  place(position, yaw) {
    this.position.copy(position);
    this._at.copy(position);
    this.hero.yaw = this.eyes.yaw = yaw;
  }

  report(r) {
    const last = this._reports.at(-1), late = this.clock() - r[0];
    if (last && r[0] <= last[0]) return;
    this._lates.push(clamp(late, 0, 900));
    if (this._lates.length > RECENT) this._lates.shift();
    // Now and then one is held up for much longer. Guessing covers that better than showing everything later.
    this._late = [...this._lates].sort((a, b) => a - b)[Math.floor(this._lates.length * 0.9)];
    this._reports.push(r);
    if (this._reports.length > 2 * REPORTS) this._reports.shift();
  }

  /** Meters down the course by now, by the last report and the speed in it. `down` is the way down. */
  farNow(down) {
    const r = this._reports.at(-1);
    return r ? r[12] + (r[4] * down.x + r[6] * down.z) * clamp((this.clock() - r[0]) / 1000, 0, 1) : 0;
  }

  onUpdate(dt) {
    // Time for the next report to arrive. It changes slowly and gently, or the rider would seem to brake and speed up.
    const apart = this._late + 1000 / REPORTS + 10 - this._behind;
    this._drift = damp(this._drift, clamp(apart * 1.5, -120, 120), 5, dt);
    this._behind += Math.abs(apart) > 500 ? apart : this._drift * dt;
    const reports = this._reports, t = this.clock() - this._behind;
    this._stamp = this.clock();
    if (!reports.length) return;
    let i = reports.length - 1;
    while (i > 0 && reports[i][0] > t) i--;
    const a = reports[i], b = reports[i + 1], { hero, eyes, tricks, _at: position } = this, v = hero.body.velocity, off = this._off;
    const known = b && t >= a[0], expected = was.copy(position).addScaled(v, dt);
    if (known) {
      const span = (b[0] - a[0]) / 1000, k = (t - a[0]) / (b[0] - a[0]);
      for (const [n, axis] of ['x', 'y', 'z'].entries()) {
        position[axis] = curve(a[1 + n], a[4 + n] * span, b[1 + n], b[4 + n] * span, k);
        v[axis] = lerp(a[4 + n], b[4 + n], k);
      }
      const turn = b[7] - a[7];
      hero.yaw = a[7] + (turn - Math.round(turn / (Math.PI * 2)) * Math.PI * 2) * k;
      hero.carve = lerp(a[8], b[8], k);
    } else {
      const s = clamp((t - a[0]) / 1000, 0, GUESS);
      v.set(a[4], a[5], a[6]);
      position.set(a[1], a[2], a[3]).addScaled(v, s);
      hero.yaw = a[7];
      hero.carve = a[8];
    }
    // After a guess, the rider glides over to the right place instead of jumping there.
    off.scale(Math.exp(-6 * dt));
    if (this._guess && (known || a !== this._guess)) {
      off.subVectors(expected, position);
      if (off.length() > 12) off.set(0, 0, 0);
    }
    this._guess = known ? null : a;
    position.add(off);
    // Whatever was guessed, nobody rides underground.
    const above = (p) => { p.y = Math.max(p.y, this.scene.terrain.heightAt(p.x, p.z) + 0.85); };
    above(position);
    this.position.copy(position);
    const near = this.watcher ? clamp(2 - position.distanceTo(this.watcher.position) / CLOSE, 0, 1) : 0;
    if (near > 0) {
      this.position.addScaled(v, (near * Math.min(this._behind, 300)) / 1000);
      above(this.position);
    }
    eyes.yaw = hero.yaw;
    hero.grounded = (a[9] & FLAGS.grounded) !== 0;
    tricks._air = hero.grounded ? null : AIR;
    tricks._lost = a[9] & FLAGS.noBoard ? 1 : 0;
    hero.weapon = WEAPONS[Math.floor(a[9] / FLAGS.weapon) & 3] ?? 'sword';
    hero.guarding = (a[9] & FLAGS.guard) !== 0;
    hero.swinging = (a[9] & FLAGS.swing) !== 0;
    tricks.trick = a[10] >= 0 ? { key: KEYS[a[10]] ?? KEYS[0], t: a[11] + Math.max(0, t - a[0]) / 1000 } : null;
  }
}
const AIR = { t: 1 }, was = new Vec3();

/** A smooth way from `p` to `q`, leaving with the speed `u` and arriving with the speed `w`. */
function curve(p, u, q, w, t) {
  const t2 = t * t, t3 = t2 * t;
  return p * (2 * t3 - 3 * t2 + 1) + u * (t3 - 2 * t2 + t) + q * (3 * t2 - 2 * t3) + w * (t3 - t2);
}

// ---- The finish ----

const matte = (color) => new Material({ color, matte: true });
const wood = matte('#5a4632'), red = matte('#c2402a'), white = matte('#efe9dc'), dark = matte('#23261c');
const post = Geometry.cylinder(0.05, 0.07, 1, 10), cloth = Geometry.box([1.5, 0.9, 0.04]), square = Geometry.box([1, 1, 0.12]);

/** A gate with a chequered banner, and flags to both sides: the finish goes right across the mountain. Nothing of it is solid. */
export class Finish extends Component {
  /** The start of the course, and the length in meters. */
  start = null;
  length = 0;

  onAttach() {
    const { terrain } = this.scene, { down, facing } = terrain, turn = facing * RAD2DEG;
    const at = (side) => {
      const x = this.start.x + down.x * this.length - down.z * side, z = this.start.z + down.z * this.length + down.x * side;
      return new Vec3(x, terrain.heightAt(x, z), z);
    };
    const add = (geometry, material, position, scale = 1, rotation = [0, turn, 0]) =>
      this.scene.create({ parent: this.entity, position, rotation, scale, components: [new MeshRenderer({ geometry, material })] });
    const pole = (p, height, thick = 1) => add(post, wood, [p.x, p.y + height / 2 - 0.4, p.z], [thick, height, thick]);

    for (let i = -14; i <= 14; i++) {
      if (i === 0) continue;
      const side = i * 18, p = at(side), across = { x: -down.z, z: down.x };
      pole(p, 5.4);
      add(cloth, i % 2 ? red : white, [p.x + across.x * 0.78, p.y + 4.4, p.z + across.z * 0.78]);
    }
    const ends = [at(-8), at(8)], top = Math.max(ends[0].y, ends[1].y, at(0).y) + 8;
    for (const p of ends) pole(p, top - p.y + 1.4, 2.6);
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 16; i++) {
        const p = at(i - 7.5);
        add(square, (i + row) % 2 ? white : dark, [p.x, top - row, p.z]);
      }
    }
  }
}
