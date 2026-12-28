// The fight during a race, from one player's side: taking weapons from the course, attacking others and being attacked.
// It shows nothing itself. This side decides whom its own attacks hit, and whether the sword was up in time for the others'.
import { Vec3, clamp } from '../../../src/index.js';
import { LAYER } from '../land.js';
import { LOCK, PARRY, SAFE } from './rules.js';

/** Meters: how close to a weapon a rider has to come, how far a sword reaches, and how far a sniper. */
const GRAB = 2.4, BLADE = 3.3, RANGE = 700;

export class Battle {
  /** Attacks on their way, by number: `{ n, by, at, kind, lands, to, heard }`. Times are in milliseconds since the start. */
  shots = new Map();
  /** Whether the sword turns an attack of this kind aside right now. */
  parries = () => false;
  /** Called with an attack when it begins. */
  onShot = null;
  /** Called with an attack and 'hit', 'parried' or 'missed' when it is over. */
  onLanded = null;

  /**
   * `race` is what the server last said about the race, `id` this player's number, `rivals` the others by id, each with a
   * `position` and `now(out)`, where they probably are by now. `clock()` gives the milliseconds since the start.
   */
  constructor({ race, id, game, rivals, clock, send }) {
    Object.assign(this, { race, id, game, rivals, clock, send });
    this._asked = new Map();
    this._safe = -Infinity;
  }

  get me() { return this.race.entries.find((e) => e.id === this.id); }
  /** `{ kind, shots }`, or null without a weapon from the course. */
  get item() { return this.me?.item ?? null; }
  get riding() { return this.race.time === null && this.clock() > 0; }

  /** Whoever can be attacked. */
  get others() {
    return this.race.entries.filter((e) => e.id !== this.id && e.time === null && !e.out && this.rivals.has(e.id));
  }

  /** Where a rider is, as far as this player can see. */
  placeOf(id) { return id === this.id ? this.game.hero.entity.position : this.rivals.get(id)?.position ?? null; }

  /** Whether a weapon on the course was taken and isn't back yet. */
  isGone(id) {
    const clock = this.clock();
    return this.race.gone?.[id] - this.race.at > clock || this._asked.get(id) > clock;
  }

  /** The next attack that will land on this player: `{ kind, left, ready }`, with the seconds left and whether a parry would work. */
  get incoming() {
    let next = null;
    for (const s of this.shots.values()) if (s.at === this.id && !(s.lands >= next?.lands)) next = s;
    if (!next) return null;
    const left = Math.max(0, next.lands - this.clock()) / 1000;
    return { kind: next.kind, left, ready: left <= PARRY[next.kind] };
  }

  /** To be called every frame. */
  update() {
    const clock = this.clock();
    if (this.riding) this._collect(clock);
    for (const s of [...this.shots.values()]) {
      if (s.at === this.id && clock >= s.lands) this._feel(s, clock);
      // Missed, or the other one's answer never came.
      else if (clock > s.lands + (s.at === null ? 0 : 2500)) { this.shots.delete(s.n); this.onLanded?.(s, 'missed'); }
    }
  }

  _collect(clock) {
    const p = this.game.hero.entity.position;
    for (const { id, position } of this.game.pickups) {
      if (Math.hypot(position.x - p.x, position.z - p.z) > GRAB || Math.abs(position.y - p.y) > 2.8 || this.isGone(id)) continue;
      // The server says who gets it. Until it has, asking once is enough.
      this._asked.set(id, clock + 1500);
      this.send({ t: 'take', id });
    }
  }

  _feel(shot, clock) {
    let how = 'missed';
    if (this.riding && clock > this._safe) how = this.parries(shot.kind) ? 'parried' : 'hit';
    this.shots.delete(shot.n);
    if (how === 'hit') {
      this._safe = clock + SAFE;
      this.game.tricks.drop();
    }
    this.send({ t: 'felt', n: shot.n, how });
    this.onLanded?.(shot, how);
  }

  /** Takes in what the server says about attacks. */
  hear(m) {
    if (m.t === 'shot') {
      const { n, by, at, kind, to } = m, shot = { n, by, at, kind, lands: m.lands - this.race.at, to, heard: this.clock() };
      this.shots.set(n, shot);
      this.onShot?.(shot);
    } else if (m.t === 'hit' && m.at !== this.id) {
      const shot = this.shots.get(m.n);
      this.shots.delete(m.n);
      if (shot) this.onLanded?.(shot, m.how);
    }
  }

  /** Fires the weapon from the course. False if there is nobody for a rocket to follow. */
  fire(kind, from, aim) {
    if (!this.riding) return false;
    const at = kind === 'bazooka' ? this.target(aim)?.id : null;
    if (kind === 'bazooka' && at === undefined) return false;
    this.send(kind === 'bazooka' ? { t: 'fire', kind, at } : { t: 'fire', kind, ...this.inSight(from, aim) });
    return true;
  }

  /** Whom a rocket would follow: someone near, and near the middle of the view. Null if nobody is within its reach. */
  target(aim) {
    const p = this.game.hero.entity.position, flat = Math.hypot(aim.x, aim.z) || 1;
    let best = null, least = Infinity;
    for (const e of this.others) {
      const q = this.placeOf(e.id), x = q.x - p.x, z = q.z - p.z, far = Math.hypot(x, z) || 1;
      if (far > LOCK) continue;
      const cost = far + 80 * Math.acos(clamp((x * aim.x + z * aim.z) / (far * flat), -1, 1));
      if (cost < least) { least = cost; best = e; }
    }
    return best;
  }

  /** What a shot straight ahead would meet: `{ at, to }`, the rider or null, and the place. */
  inSight(from, aim) {
    const wall = this.game.scene.physics.raycast(from, aim, RANGE, { mask: LAYER.WORLD });
    let at = null, near = wall ? from.distanceTo(wall.point) : RANGE;
    for (const e of this.others) {
      const q = this.placeOf(e.id), along = tmp.copy(q).sub(from).dot(aim);
      if (along < 0.5 || along > near) continue;
      // From the board to the hat, with some help from far away.
      tmp.copy(from).addScaled(aim, along).sub(q);
      tmp.y -= clamp(tmp.y, -0.75, 0.65);
      if (tmp.length() > Math.min(0.4 + along * 0.004, 1.4)) continue;
      at = e.id;
      near = along;
    }
    return { at, to: from.clone().addScaled(aim, near).toArray().map((n) => Math.round(n * 100) / 100) };
  }

  /** Cuts whoever the sword can reach, but nobody in `struck` again. True if someone new was in the way. */
  cut(struck) {
    if (!this.riding) return false;
    const { hero, eyes } = this.game, yaw = eyes?.yaw ?? hero.yaw, p = hero.entity.position, before = struck.size;
    const reached = (q) => {
      const x = q.x - p.x, z = q.z - p.z, far = Math.hypot(x, z);
      return Math.abs(q.y - p.y) < 2 && (far < 1.2 || (far < BLADE && (x * -Math.sin(yaw) + z * -Math.cos(yaw)) / far > -0.25));
    };
    for (const { id } of this.others) {
      const rival = this.rivals.get(id);
      // Others are shown a moment late. Side by side, each would see the other one behind, so where they are by now counts too.
      if (struck.has(id) || !(reached(rival.position) || reached(rival.now(tmp)))) continue;
      struck.add(id);
      this.send({ t: 'fire', kind: 'sword', at: id });
    }
    return struck.size > before;
  }
}

const tmp = new Vec3();
