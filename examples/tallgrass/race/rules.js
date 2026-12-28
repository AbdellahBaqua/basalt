// What the race server and the game both have to agree on.

export const MAX_RIDERS = 8;
/** Meters down the mountain from the start to the finish. */
export const LENGTHS = { short: 1000, medium: 2000, long: 4000 };
/** Milliseconds from the moment everyone in the lobby is ready until the race begins. */
export const STARTING = 5000;
/** Milliseconds from the moment everyone's land is ready to the start. */
export const COUNTDOWN = 4000;
/** How often a rider tells the others where they are, per second. */
export const REPORTS = 30;
/** One jacket for each place in the room. */
export const COLORS = ['#d9552f', '#3f8fd2', '#e3b43c', '#8a5fc4', '#38a37d', '#d873a3', '#efe9dc', '#4b5568'];

/**
 * A rider's report is a list of numbers: milliseconds since the start, place, velocity, yaw, carve, flags, trick, seconds
 * into the trick, and meters down the course.
 */
export const REPORT_LENGTH = 13;
/** The weapon a rider holds is in the flags as well: its place in WEAPONS times `weapon`. */
export const FLAGS = { grounded: 1, noBoard: 2, weapon: 4, guard: 16, swing: 32 };

// ---- Weapons ----

/** Everyone always has the sword. The others lie on the course. */
export const WEAPONS = ['sword', 'sniper', 'bazooka'];
/** How often one that was picked up can be fired. */
export const SHOTS = { sniper: 2, bazooka: 1 };
/** A rocket can't follow anyone who is farther away than this, in meters. */
export const LOCK = 1000;
/** Milliseconds between two shots of one rider. */
export const PAUSE = 900;
/** An attack is parried if the sword went up at most this many seconds before it lands. */
export const PARRY = { sword: 0.45, bazooka: 0.35, sniper: 0.16 };
/** Milliseconds until a weapon lies on the course again after someone took it. */
export const RETURN = 8000;
/** Milliseconds in which a rider who was knocked down can't be knocked down again. */
export const SAFE = 2500;

/** Milliseconds from an attack until it lands. A rocket takes longer from farther away. */
export function flightOf(kind, meters) {
  if (kind === 'bazooka') return Math.min(Math.max((meters / 70) * 1000, 1400), 4500);
  return kind === 'sniper' ? 550 : 150;
}

/** The weapons on a course, in rows across it: `far` is in meters down the course, `side` to the right of its middle. */
export function pickupsOf({ seed, length }) {
  const out = [];
  for (let row = 0, far = 120; far < length - 60; row++, far += 220) {
    for (let i = -5; i <= 5; i++) out.push({ id: out.length, kind: (seed + row + i) & 1 ? 'sniper' : 'bazooka', far: far + (i & 1) * 9, side: i * 14 });
  }
  return out;
}

// ---- Names, places and times ----

/** A name as it is shown to others: one line, at most 16 characters. */
export function tidyName(text) {
  const plain = String(text ?? '').normalize('NFC').replace(/[\p{C}\p{Z}\s]+/gu, ' ').trim();
  return [...plain].slice(0, 16).join('').trim() || 'Rider';
}

/** Riders start side by side, this far to the right of the middle, in meters. */
export const laneOf = (index, count) => (index - (count - 1) / 2) * 2.5;

/** Meters down the course at a point. Going sideways doesn't count. */
export const progressAt = (terrain, start, p) => (p.x - start.x) * terrain.down.x + (p.z - start.z) * terrain.down.z;

/** Races are held by day, at an hour that depends on the land. */
export const hourOf = (seed) => 7.5 + ((seed % 997) / 997) * 9.5;

/** `1:07.3` */
export function clockText(seconds) {
  const tenths = Math.max(0, Math.floor(seconds * 10 + 1e-6)), s = Math.floor(tenths / 10) % 60;
  return `${Math.floor(tenths / 600)}:${String(s).padStart(2, '0')}.${tenths % 10}`;
}

export function ordinal(n) {
  const tens = n % 100;
  return n + (tens > 10 && tens < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th');
}

/** Best first: by time for those who finished, then by how far the others got. */
export const byPlace = (a, b) => (a.time ?? Infinity) - (b.time ?? Infinity) || b.far - a.far;
