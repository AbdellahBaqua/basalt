// Turns what happened in the training environment back into the game that people see.
import { MOVES, Pilot, STEPS, observe, SEEN } from './pilot.js';
import { KEPT } from './env.js';
import { complete } from './settings.js';

/** Farther than this from the recording, in meters, and the player is put back on it. */
const DRIFT = 0.05;

/**
 * Rides a recording again: the same land and the same decisions. The physics are the same as in training, so the same ride
 * comes out. Another browser may round a number differently, and jumping to a moment in the middle loses the trick that was
 * going on there; for those cases it compares itself with the recording at every decision.
 *
 *   const replay = new Replay(recording);
 *   const game = buildGame({ seed: replay.seed, driver: replay.pilot });
 *   replay.begin(game);
 */
export class Replay {
  constructor({ seed, yaw, actions, states, events = [], settings = { cooldown: 0 } }) {
    /** What the agent was trained with. The first recordings are from before there was a cooldown, or a choice. */
    this.settings = complete(settings);
    this.events = events;
    this.seed = seed;
    this.yaw = yaw;
    this.actions = actions.split(' ').map((a) => [...a].map(Number));
    this.states = states;
    this.length = this.actions.length;
    /** The farthest it has been from the recording, in meters. */
    this.drift = 0;
    this.pilot = new Pilot();
    this.pilot.choose = (n) => {
      if (n >= this.length) return [3, 1, 0];
      this._compare(n);
      return this.actions[n];
    };
  }

  begin(game) {
    this.game = game;
    this.pilot.tricks = game.tricks;
    this.pilot.eyes = game.eyes;
    game.hero.jumpCooldown = this.settings.cooldown;
    game.hero.yaw = this.yaw;
    if (game.eyes) game.eyes.yaw = this.yaw;
  }

  /** Whole decisions that have been carried out. */
  get done() { return Math.min(this.length, Math.floor(this.pilot._tick / STEPS)); }

  get over() { return this.pilot._tick >= this.length * STEPS; }

  speedAt(n) { return Math.hypot(this.states[n * KEPT + 3], this.states[n * KEPT + 5]); }

  /** Jumps to the n-th decision. */
  seek(n) {
    const { pilot, game: { hero, tricks } } = this;
    pilot.count = Math.max(0, Math.min(this.length - 1, n));
    pilot._tick = pilot.count * STEPS;
    tricks.trick = tricks._air = tricks._queued = null;
    tricks._boost = tricks._lost = 0;
    hero._sinceJump = hero._sinceTakeoff = Infinity;
    this._put(pilot.count);
  }

  _compare(n) {
    const { x, y, z } = this.game.hero.body.position, { states } = this, o = n * KEPT;
    const off = Math.hypot(x - states[o], y - states[o + 1], z - states[o + 2]);
    this.drift = Math.max(this.drift, off);
    if (off > DRIFT) this._put(n);
  }

  _put(n) {
    const { hero } = this.game, { states: s, pilot } = this, o = n * KEPT;
    hero.body.position.set(s[o], s[o + 1], s[o + 2]);
    hero.body.velocity.set(s[o + 3], s[o + 4], s[o + 5]);
    hero.yaw = pilot.yawBefore = s[o + 6];
    pilot.turn = s[o + 7];
  }
}

/** Lets a trained agent ride in a game by itself, on any land, by the rules it was trained with. */
export function driveWith(policy, settings) {
  const pilot = new Pilot(), seen = new Float32Array(SEEN), speeds = [];
  return {
    pilot,
    settings: complete(settings),
    /** The speed in m/s at every decision so far. */
    speeds,
    begin(game) {
      pilot.tricks = game.tricks;
      pilot.eyes = game.eyes;
      game.hero.jumpCooldown = this.settings.cooldown;
      pilot.choose = () => {
        speeds.push(game.hero.speedOverGround);
        return policy.act(observe(game, pilot, seen));
      };
    },
  };
}

const STEER = ['spinning right', 'hard right', 'right', 'straight', 'left', 'hard left', 'spinning left'];
const LEAN = ['braking', 'coasting', 'pushing'];
/** An action in words. */
export const describe = ([turn, lean, move]) => [STEER[turn], LEAN[lean], MOVES[move] === 'none' ? '' : MOVES[move] === 'jump' ? 'jump' : 'trick'].filter(Boolean).join(', ');
