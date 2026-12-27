// What the agent can do and what it can see. Training and the replay in the real game both use exactly this.
import { Component, clamp, damp } from '../src/index.js';
import { Hero } from '../examples/tallgrass/player.js';
import { TRICKS } from '../examples/tallgrass/tricks.js';

/** The agent decides once every this many physics steps: 10 times a second. */
export const STEPS = 6;
export const STEP_TIME = 1 / 60;
export const DECISION_TIME = STEPS * STEP_TIME;


// ---- Actions: one choice from each list ----

/** How fast to turn, in rad/s. Positive is left. The fast ones are for spins in the air. */
export const TURNS = [-6, -2, -0.6, 0, 0.6, 2, 6];
/** The S and W keys: brake, coast, push. */
export const LEANS = [-1, 0, 1];
export const MOVES = ['none', 'jump', ...Object.keys(TRICKS)];
export const CHOICES = [TURNS.length, LEANS.length, MOVES.length];
/**
 * How an untrained agent leans toward each choice, as logarithms of the odds: mostly straight on, with a move now and then.
 * One that presses everything at random starts a second flip before the first has landed, crashes every time, and
 * concludes that tricks are bad.
 */
export const HABITS = [[0, 0, 0, 1.5, 0, 0, 0], [0, 0, 0], [3, 0, 0, 0, 0, 0]];

/** Steers the player the way a person would, with Shift always held. `choose(n)` returns the n-th decision. */
export class Pilot extends Component {
  choose = null;
  action = [3, 1, 0];
  /** Decisions made so far. */
  count = 0;
  /** Turning speed in rad/s. It eases toward the chosen one, like a wrist would. */
  turn = 0;

  _tick = 0;

  onFixedUpdate(dt) {
    const hero = (this.hero ??= this.entity.get(Hero));
    if (this._tick++ % STEPS === 0) {
      this.action = this.choose?.(this.count) ?? this.action;
      this.count++;
      const move = MOVES[this.action[2]];
      if (move === 'jump') hero.jump();
      else if (move !== 'none') this.tricks?.do(move);
    }
    hero.glide = true;
    hero.stick.x = 0;
    hero.stick.y = LEANS[this.action[1]];
    this.turn = damp(this.turn, TURNS[this.action[0]], 14, dt);
    this.yawBefore = hero.yaw;
    hero.yaw += this.turn * dt;
  }

  /** The view turns smoothly from one physics step to the next, whatever the frame rate. */
  onUpdate() {
    if (!this.eyes || !this.hero) return;
    const { scene } = this;
    this.eyes.yaw = this.yawBefore + (this.hero.yaw - this.yawBefore) * clamp(scene._accumulator / scene.fixedStep, 0, 1);
  }
}

// ---- What it sees ----

// Everything is measured from the player, along the way it is moving. Nothing says where it is on the map, which compass
// direction it faces or which way the mountain runs, so there is nothing about a single land to learn by heart.

const [CENTER, SIDES] = [[2, 4, 6, 8, 11, 14, 18, 23, 29, 36, 45, 60], [4, 9, 16, 25, 40, 60]];
/** Where the height of the ground is felt: `[ahead, to the right, distance]`. */
const FEELERS = [
  ...CENTER.map((d) => [d, 0, d]),
  ...[-55, -30, -12, 12, 30, 55].flatMap((deg) => SIDES.map((d) => [d * Math.cos((deg * Math.PI) / 180), d * Math.sin((deg * Math.PI) / 180), d])),
];
const OBSTACLES = 4;
const TRICK_KEYS = Object.keys(TRICKS), TRICK_LIST = Object.values(TRICKS);

export const SEEN = 27 + FEELERS.length + OBSTACLES * 4;

/** Writes what the agent sees into `out`, `SEEN` numbers of about -2 to 2. */
export function observe({ hero, tricks, scene, landmarks, kiosks }, pilot, out) {
  const { position: p, velocity: v } = hero.body, { terrain } = scene;
  // The way it moves, or the way it looks when it hardly moves.
  let fx = v.x - Math.sin(hero.yaw) * 1.5, fz = v.z - Math.cos(hero.yaw) * 1.5;
  const length = Math.hypot(fx, fz) || 1;
  fx /= length; fz /= length;
  const sx = -fz, sz = fx, feet = p.y - 0.9, air = tricks._air, look = [-Math.sin(hero.yaw), -Math.cos(hero.yaw)];

  let o = 0;
  const put = (value) => { out[o++] = value; };
  const e = 0.5, level = terrain.heightAt(p.x, p.z);
  put((v.x * fx + v.z * fz) / 20);
  put((v.x * sx + v.z * sz) / 10);
  put(v.y / 10);
  put(hero.speedOverGround / 20 - 1);
  put(look[0] * fx + look[1] * fz);
  put(look[0] * sx + look[1] * sz);
  put(pilot.turn / 6);
  put(hero.grounded ? 1 : 0);
  put(clamp((feet - level) / 2, 0, 3));
  put((terrain.heightAt(p.x + fx * e, p.z + fz * e) - terrain.heightAt(p.x - fx * e, p.z - fz * e)) / (2 * e));
  put((terrain.heightAt(p.x + sx * e, p.z + sz * e) - terrain.heightAt(p.x - sx * e, p.z - sz * e)) / (2 * e));
  put(air ? Math.min(air.t, 3) : 0);
  put(air ? clamp(air.spun / (Math.PI * 2), -3, 3) : 0);
  put(air ? air.done.length / 2 : 0);
  for (const trick of TRICK_LIST) put(air?.done.includes(trick) ? 1 : 0);
  for (const key of TRICK_KEYS) put(tricks.trick?.key === key ? 0.2 + tricks.trick.t / TRICKS[key].time : 0);
  put(tricks._queued ? 1 : 0);
  put(tricks._lost);
  put(tricks._boost / 5);
  put(hero.carve / 20);
  put(Math.min(hero.jumpWait, 6) / 2);

  for (const [ahead, side, distance] of FEELERS) {
    put((terrain.heightAt(p.x + fx * ahead + sx * side, p.z + fz * ahead + sz * side) - feet) / (distance * 0.5 + 1));
  }

  // The nearest things ahead that it could run into.
  let count = 0;
  const visit = (x, z, radius) => {
    const dx = x - p.x, dz = z - p.z, ahead = dx * fx + dz * fz, side = dx * sx + dz * sz;
    if (ahead < -2 || ahead > 70 || Math.abs(side) > 6 + ahead * 0.5) return;
    let i = count < OBSTACLES ? count++ : near[OBSTACLES - 1].ahead > ahead ? OBSTACLES - 1 : -1;
    if (i < 0) return;
    const slot = near[i];
    slot.ahead = ahead; slot.side = side; slot.radius = radius;
    for (; i > 0 && near[i - 1].ahead > ahead; i--) { near[i] = near[i - 1]; near[i - 1] = slot; }
  };
  landmarks.solids(p.x, p.z, visit);
  kiosks.solids(visit);
  for (let i = 0; i < OBSTACLES; i++) {
    const n = near[i], there = i < count;
    put(there ? 1 : 0);
    put(there ? 1 - n.ahead / 70 : 0);
    put(there ? clamp(n.side / 8, -3, 3) : 0);
    put(there ? n.radius : 0);
  }
  return out;
}

const near = Array.from({ length: OBSTACLES }, () => ({ ahead: 0, side: 0, radius: 0 }));
