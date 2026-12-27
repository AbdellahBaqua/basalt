// The game as a training environment: the same land, physics and tricks, with everything that is only there to be seen
// or heard left out. Forgetting that much changes nothing about the ride, which tests/training.test.mjs checks.
import { buildGame } from '../examples/tallgrass/game.js';
import { DECISION_TIME, Pilot, SEEN, STEPS, STEP_TIME, observe } from './pilot.js';
import { DEFAULTS, pointsAt, pointsFor } from './settings.js';

/** Numbers kept about the player at every decision of a recording. */
export const KEPT = 8;

/**
 *   const env = new GlideEnv();
 *   let seen = env.reset(1234);
 *   while (!env.over) { const points = env.step([turn, lean, move]); seen = env.seen; }
 *
 * A ride always has its full length, even after a crash. Ending it early would teach an agent that is losing points to
 * crash on purpose.
 */
export class GlideEnv {
  /** `ride` is the number of decisions in a ride, if it isn't to come from the settings. */
  constructor({ settings = DEFAULTS, ride = Math.round(settings.ride / DECISION_TIME) } = {}) {
    this.settings = settings;
    this.ride = ride;
    this.seen = new Float32Array(SEEN);
    this.game = null;
  }

  /** Starts a ride on the land with this seed. `yaw` is the direction to look in at first, as in the game unless given. */
  reset(seed, yaw = null) {
    this.game?.scene.clear();
    this.pilot = new Pilot();
    this.game = buildGame({ seed, view: false, driver: this.pilot });
    this.pilot.tricks = this.game.tricks;
    this.game.hero.jumpCooldown = this.settings.cooldown;
    if (yaw !== null) this.game.hero.yaw = yaw;
    this.pilot.choose = () => this._action;
    this.landed = {};
    this.bails = 0;
    /** `[decision, tricks landed, crashes]` for each time something happened. */
    this.events = [];
    this.game.tricks.onLanded = ({ names }) => {
      for (const n of names) this.landed[n] = (this.landed[n] ?? 0) + 1;
      this.events.push([this.count, names.length, 0]);
    };
    this.game.tricks.onBail = () => {
      this.bails++;
      this.events.push([this.count, 0, 1]);
    };
    this.seed = seed;
    this.firstYaw = this.game.hero.yaw;
    this.count = 0;
    this.points = this.meters = this.top = 0;
    return observe(this.game, this.pilot, this.seen);
  }

  get over() { return this.count >= this.ride; }

  /** Carries out one decision and returns the points it earned. */
  step(action) {
    const { game: { scene, hero }, settings, events } = this, before = events.length;
    this._action = action;
    let points = 0;
    for (let i = 0; i < STEPS; i++) {
      scene.fixedUpdate(STEP_TIME);
      const speed = hero.speedOverGround;
      points += pointsAt(speed, settings) * STEP_TIME;
      this.meters += speed * STEP_TIME;
      if (speed > this.top) this.top = speed;
    }
    scene.update(DECISION_TIME);
    for (let i = before; i < events.length; i++) points += pointsFor(events[i][1], events[i][2], settings);
    this.count++;
    this.points += points;
    observe(this.game, this.pilot, this.seen);
    return points;
  }

  /** Where the player is and how it moves: what a recording keeps for every decision. */
  state(out, o = 0) {
    const { position: p, velocity: v } = this.game.hero.body;
    out[o] = p.x; out[o + 1] = p.y; out[o + 2] = p.z;
    out[o + 3] = v.x; out[o + 4] = v.y; out[o + 5] = v.z;
    out[o + 6] = this.game.hero.yaw; out[o + 7] = this.pilot.turn;
  }

  summary() {
    const seconds = this.count * DECISION_TIME;
    return {
      seed: this.seed, seconds, points: this.points, perSecond: this.points / seconds, kmh: (this.meters / seconds) * 3.6, topKmh: this.top * 3.6,
      landed: this.landed, tricks: Object.values(this.landed).reduce((a, b) => a + b, 0), bails: this.bails,
    };
  }
}

/** Plays one whole ride with `choose(seen, n)` and returns how it went, with a recording that the real game can replay. */
export function playRide(env, seed, choose, { record = false, yaw = null } = {}) {
  let seen = env.reset(seed, yaw);
  const actions = [], states = record ? new Float64Array((env.ride + 1) * KEPT) : null;
  while (!env.over) {
    if (record) env.state(states, env.count * KEPT);
    const action = [...choose(seen, env.count)];
    actions.push(action);
    env.step(action);
    seen = env.seen;
  }
  const out = env.summary();
  if (!record) return out;
  env.state(states, env.count * KEPT);
  // Whole millimeters and thousandths keep the file small.
  return {
    ...out,
    recording: {
      version: 2, ...out, settings: env.settings, yaw: env.firstYaw, events: env.events,
      actions: actions.map((a) => a.join('')).join(' '), states: [...states].map((v) => Math.round(v * 1000) / 1000),
    },
  };
}
