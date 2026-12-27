// Everything about the training that can be adjusted. The panel on the replay page, the training program and its --help are
// all made from this list.

/** `value` is the default. `key` is the name to use with --set. */
export const PARTS = [
  {
    title: 'Reward', live: true, items: [
      { key: 'par', label: 'Speed worth nothing', unit: 'km/h', value: 50, min: 0, max: 200, step: 1 },
      { key: 'above', label: 'Points a second for each km/h above it', value: 1, min: 0, max: 10, step: 0.1 },
      { key: 'below', label: 'Points a second lost for each km/h below it', value: 1, min: 0, max: 10, step: 0.1 },
      { key: 'trick', label: 'Points for each trick landed', value: 0, min: 0, max: 500, step: 5 },
      { key: 'bail', label: 'Points lost for each crash', value: 0, min: 0, max: 500, step: 5 },
    ],
  },
  {
    title: 'Rules', items: [
      { key: 'cooldown', label: 'Time from one jump to the next', unit: 's', value: 2, min: 0, max: 10, step: 0.1 },
      { key: 'ride', label: 'Length of a ride', unit: 's', value: 60, min: 10, max: 600, step: 10 },
    ],
  },
  {
    title: 'Learning', items: [
      { key: 'steps', label: 'Decisions to train for, 10 per second of riding', value: 5e6, min: 1e4, max: 1e10, step: 1e5, whole: true },
      { key: 'rate', label: 'Learning rate', value: 0.0003, min: 0.000001, max: 0.01, step: 0.0001 },
      { key: 'ahead', label: 'How far ahead it cares (discount)', unit: 's', value: 10, min: 0.5, max: 200, step: 1 },
      { key: 'curiosity', label: 'Curiosity (entropy bonus)', value: 0.006, min: 0, max: 0.2, step: 0.001 },
      { key: 'trace', label: 'Trust in what happened over what was expected (GAE lambda)', value: 0.95, min: 0, max: 1, step: 0.01 },
      { key: 'clip', label: 'Largest change per round (clip range)', value: 0.2, min: 0.01, max: 1, step: 0.05 },
      { key: 'epochs', label: 'Passes over each round (epochs)', value: 4, min: 1, max: 30, step: 1, whole: true },
      { key: 'batch', label: 'Decisions per change to the weights (batch size)', value: 512, min: 32, max: 65536, step: 32, whole: true },
      { key: 'rides', label: 'Rides at once (environments)', value: 32, min: 1, max: 256, step: 1, whole: true },
      { key: 'span', label: 'Decisions per ride and round (horizon)', value: 256, min: 16, max: 2048, step: 16, whole: true },
    ],
  },
];

export const ITEMS = PARTS.flatMap((p) => p.items);
export const DEFAULTS = Object.freeze(Object.fromEntries(ITEMS.map((i) => [i.key, i.value])));

/** What is wrong with a value, in words, or null. */
export function problemWith(key, value) {
  const item = ITEMS.find((i) => i.key === key);
  if (!item) return `There is no setting called "${key}". There are: ${ITEMS.map((i) => i.key).join(', ')}.`;
  if (typeof value !== 'number' || !Number.isFinite(value)) return `${key} has to be a number.`;
  if (value < item.min || value > item.max) return `${key} has to be between ${item.min} and ${item.max}.`;
  if (item.whole && !Number.isInteger(value)) return `${key} has to be a whole number.`;
  return null;
}

/** A full set of settings from some of them. Whatever makes no sense is left at its default. */
export const complete = (some = {}) => Object.fromEntries(ITEMS.map((i) => [i.key, problemWith(i.key, some?.[i.key]) ? i.value : some[i.key]]));

/** Only the settings that are not at their defaults. */
export const changed = (settings) => Object.fromEntries(ITEMS.filter((i) => settings[i.key] !== i.value).map((i) => [i.key, settings[i.key]]));

/** Points per second at a speed in m/s. */
export function pointsAt(speed, { par, above, below } = DEFAULTS) {
  const over = speed * 3.6 - par;
  return over * (over > 0 ? above : below);
}

/** Points for things that happen at once: tricks landed and crashes. */
export const pointsFor = (tricks, bails, { trick, bail } = DEFAULTS) => tricks * trick - bails * bail;
