// Trains an agent to ride. See the README, or run: npm run train -- --help
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism, constants, setPriority } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { Worker } from 'node:worker_threads';
import { Random } from '../src/index.js';
import { DECISION_TIME } from './pilot.js';
import { Adam, Scales, learningFrom } from './ppo.js';
import { Policy, decode, encode } from './policy.js';
import { ITEMS, changed, complete, problemWith } from './settings.js';

const HELP = `Trains an agent to ride down the mountain. Watch it afterwards with "npm start" at http://localhost:5173/training/

  npm run train -- --name mine --set par=80 --set trick=20

  --name     Folder for the results, in training/runs (default: a date and time)
  --set      Change one of the settings below. The page has a panel for them that writes this command for you
  --steps    The same as --set steps=...
  --workers  Threads to use (default: all but one of this computer's)
  --resume   Go on with the run of that name, with the settings it has, for --steps more
  --seed     Another number gives another training (default: 1)
  --minutes  Stop after this long, whatever --steps says

Ctrl+C stops it and keeps what it has learned.

Settings and their defaults:
${ITEMS.map((i) => `  ${`${i.key}=${i.value}`.padEnd(18)}${i.label}${i.unit ? `, in ${i.unit}` : ''}`).join('\n')}`;
const stop = (text) => { console.error(text); process.exit(1); };

const { values: options } = parseArgs({
  options: {
    name: { type: 'string' }, set: { type: 'string', multiple: true, default: [] }, steps: { type: 'string' }, workers: { type: 'string' }, seed: { type: 'string', default: '1' },
    minutes: { type: 'string' }, resume: { type: 'boolean', default: false }, help: { type: 'boolean', default: false },
  },
});
if (options.help) { console.log(HELP); process.exit(); }

const number = (key, fallback) => {
  if (options[key] === undefined) return fallback;
  const n = Number(options[key]);
  if (!(n > 0)) stop(`--${key} has to be a number above 0.`);
  return n;
};
const seed = number('seed'), minutes = number('minutes', Infinity);
const name = options.name ?? new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-');
if (!/^[\w.-]+$/.test(name)) stop('--name can hold letters, digits, dots, dashes and underscores.');

const folder = join(fileURLToPath(new URL('./runs/', import.meta.url)), name), at = (file) => join(folder, file);
const resuming = options.resume;
if (resuming && !existsSync(at('checkpoint.json'))) stop(`There is no run called "${name}" to resume.`);
if (!resuming && existsSync(at('policy.json'))) stop(`There already is a run called "${name}". Add --resume to go on with it, or pick another --name.`);

const chosen = {};
for (const pair of options.set) {
  const [, key, text] = /^\s*(\w+)\s*=\s*(\S+)\s*$/.exec(pair) ?? stop(`--set needs a name and a number, such as --set par=80, not "${pair}".`);
  chosen[key] = Number(text);
}
if (options.steps !== undefined) chosen.steps = number('steps');
for (const [key, value] of Object.entries(chosen)) if (problemWith(key, value)) stop(problemWith(key, value));
if (resuming && Object.keys(chosen).some((key) => key !== 'steps')) stop('A run keeps the settings it started with, so its results stay comparable. Start a new one to change them.');

const checkpoint = resuming ? JSON.parse(readFileSync(at('checkpoint.json'), 'utf8')) : null;
/** What people choose, and what the learning makes of it. */
const settings = complete({ ...checkpoint?.settings, ...chosen }), learning = learningFrom(settings), { steps } = settings;
const threads = Math.min(settings.rides, Math.round(number('workers', Math.max(1, availableParallelism() - 1))));
let earlier = null;
try { earlier = checkpoint && Policy.from(checkpoint.policy); } catch (error) { stop(`${error.message} Start a new run instead.`); }
mkdirSync(at('replays'), { recursive: true });

/** Through a second file, so that stopping halfway can't leave half a file behind. */
function save(file, content) {
  writeFileSync(at(`${file}.new`), JSON.stringify(content));
  renameSync(at(`${file}.new`), at(file));
}

// Leaves the computer usable for other things.
try { setPriority(constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* Some systems don't allow it. */ }

const share = (bytes) => new SharedArrayBuffer(bytes);
const shared = share(Policy.bytes()), policy = new Policy(shared), adam = new Adam(policy.size), scales = new Scales();
let done = 0, best = -Infinity, round = 0, nextReplay = 0, seconds = 0;

if (resuming) {
  const c = checkpoint;
  policy.data.set(earlier.data);
  adam.mean.set(decode(c.adam.mean));
  adam.square.set(decode(c.adam.square));
  adam.time = c.adam.time;
  Object.assign(scales, { count: c.scales.count, mean: Float64Array.from(c.scales.mean), m2: Float64Array.from(c.scales.m2) });
  ({ done, best, round, nextReplay, seconds } = c);
} else {
  policy.init(((r) => () => r.next())(new Random(seed)));
  writeFileSync(at('log.csv'), 'decisions,minutes,training points per second,test points per second,test km/h,test top km/h,test tricks per minute,test bails per minute\n');
}

const perThread = Math.ceil(settings.rides / threads);
const workers = Array.from({ length: threads }, (_, i) => {
  const gradients = share(policy.size * 4);
  const worker = new Worker(new URL('./worker.mjs', import.meta.url), { workerData: { shared, gradients, rides: perThread, seed: seed * 1000 + round * 37 + i, settings: learning } });
  let answer = null;
  worker.on('message', (m) => answer(m));
  worker.on('error', (error) => { console.error(error); process.exit(1); });
  return { gradients: new Float32Array(gradients), ask: (job) => new Promise((resolve) => { answer = resolve; worker.postMessage(job); }), stop: () => worker.terminate() };
});
const all = (job) => Promise.all(workers.map((w, i) => w.ask(typeof job === 'function' ? job(i) : job)));

/** Rides the test lands, which the agent never trains on, and keeps the result. */
const LANDS = Array.from({ length: 24 }, (_, i) => i);
async function test(training) {
  const showpiece = 0, rides = (await all((i) => ({ job: 'test', lands: LANDS.filter((l) => l % threads === i), record: [showpiece] }))).flat();
  const mean = (f) => rides.reduce((a, r) => a + f(r), 0) / rides.length, perMinute = 60 / settings.ride;
  const score = { points: mean((r) => r.perSecond), kmh: mean((r) => r.kmh), top: Math.max(...rides.map((r) => r.topKmh)), tricks: mean((r) => r.tricks) * perMinute, bails: mean((r) => r.bails) * perMinute };
  const { recording } = rides.find((r) => r.seed === showpiece), about = { decisions: done, score, settings };
  appendFileSync(at('log.csv'), [done, (seconds / 60).toFixed(1), training.toFixed(2), score.points.toFixed(2), score.kmh.toFixed(1), score.top.toFixed(1), score.tricks.toFixed(1), score.bails.toFixed(1)].join(',') + '\n');
  if (done >= nextReplay) {
    save(`replays/${String(done).padStart(10, '0')}.json`, { ...about, ...recording });
    nextReplay = Math.max(100000, done * 1.6);
  }
  let news = '';
  if (score.points > best) {
    best = score.points;
    news = '  best so far';
    save('policy.json', { ...about, policy });
    save('replays/best.json', { ...about, ...recording });
  }
  save('checkpoint.json', {
    done, best, round, nextReplay, seconds, settings, policy, adam: { mean: encode(adam.mean), square: encode(adam.square), time: adam.time },
    scales: { count: scales.count, mean: [...scales.mean], m2: [...scales.m2] },
  });
  console.log(`${(done / 1e6).toFixed(2).padStart(7)}M decisions ${(seconds / 60).toFixed(1).padStart(6)} min   test lands: ${score.points.toFixed(1).padStart(6)} points/s, ${score.kmh.toFixed(0).padStart(3)} km/h, ${score.tricks.toFixed(0).padStart(3)} tricks and ${score.bails.toFixed(1)} bails a minute${news}`);
}

let stopping = false;
process.on('SIGINT', () => {
  if (stopping) process.exit(1);
  stopping = true;
  console.log('Finishing this round, then saving. Press Ctrl+C again to quit without that.');
});

const goal = done + steps, sum = new Float32Array(policy.size);
console.log(`Run "${name}" with ${threads} ${threads === 1 ? 'thread' : 'threads'}. Results go to ${relative(process.cwd(), folder) || folder}.`);
const different = Object.entries(changed(settings));
if (different.length) console.log(`Settings: ${different.map(([key, value]) => `${key}=${value}`).join(', ')}, the others as usual.`);
let clock = performance.now();
const tick = () => { const now = performance.now(); seconds += (now - clock) / 1000; clock = now; };
const started = seconds;
if (!resuming) await test(0);

let sinceTest = 0, earned = 0, counted = 0;
while (done < goal && !stopping && seconds - started < minutes * 60) {
  const parts = await all({ job: 'collect' });
  let count = 0, gainSum = 0, gainSquares = 0;
  for (const p of parts) {
    count += p.count;
    gainSum += p.gains.sum;
    gainSquares += p.gains.squares;
    earned += p.points;
    counted += p.count;
  }
  const mean = gainSum / count, spread = Math.sqrt(Math.max(gainSquares / count - mean * mean, 1e-12));
  const batches = Math.max(1, Math.round(count / learning.batch)), rate = learning.rate * Math.max(0.15, 1 - (done - (goal - steps)) / steps);
  learning: for (let epoch = 0; epoch < learning.epochs; epoch++) {
    await all({ job: 'shuffle' });
    for (let part = 0; part < batches; part++) {
      const answers = await all({ job: 'learn', part, parts: batches, mean, spread });
      const n = answers.reduce((a, b) => a + b.count, 0), shift = answers.reduce((a, b) => a + b.shift, 0) / n;
      if (shift > learning.maxShift) break learning;
      sum.fill(0);
      for (const { gradients } of workers) for (let i = 0; i < sum.length; i++) sum[i] += gradients[i];
      let size = 0;
      for (let i = 0; i < sum.length; i++) { sum[i] /= n; size += sum[i] * sum[i]; }
      const shrink = Math.min(1, learning.maxGradient / (Math.sqrt(size) + 1e-8));
      if (shrink < 1) for (let i = 0; i < sum.length; i++) sum[i] *= shrink;
      adam.step(policy.weights, sum, rate);
    }
  }
  // Only now: within a round, everything has to be seen on the same scale.
  for (const p of parts) scales.add(p.count, p.raw);
  scales.write(policy);
  done += count;
  round++;
  sinceTest += count;
  tick();
  if (sinceTest >= 160000 || done >= goal || stopping || seconds - started >= minutes * 60) {
    await test(earned / (counted * DECISION_TIME));
    sinceTest = earned = counted = 0;
    tick();
  }
}
console.log(`Stopped after ${(done / 1e6).toFixed(2)}M decisions. Best on the test lands: ${best.toFixed(1)} points per second.\nWatch it: npm start, then http://localhost:5173/training/?run=${name}\nGo on:    npm run train -- --name ${name} --resume`);
for (const w of workers) w.stop();
