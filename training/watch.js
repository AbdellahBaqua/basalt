// The page for watching agents: recordings from the training environment, or a trained agent on a land it has never seen,
// both played in the real game.
import { Engine } from '../src/index.js';
import { buildGame } from '../examples/tallgrass/game.js';
import { DECISION_TIME, PAR, pointsAt } from './pilot.js';
import { Policy } from './policy.js';
import { Replay, describe, driveWith } from './replay.js';
import { Chase, Rider } from './rider.js';

const $ = (id) => document.getElementById(id);
const LIVE = 'live';
const signed = (n, digits = 0) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(digits)}`;
const decisions = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} million decisions` : `${Math.round(n / 1000)},000 decisions`);

let engine, game, replay, pilot, chase, rider, runs = [];
/** Speed in m/s at every decision, for the chart. */
let speeds = [];
let points = 0, outside = true, trickTimer = 0;

async function load(path) {
  const response = await fetch(path, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${path} is missing.`);
  return response.json();
}

function say(text, problem = false) {
  $('about').textContent = text;
  $('about').classList.toggle('problem', problem);
}

// ---- What to watch ----

const option = (value, text) => Object.assign(document.createElement('option'), { value, textContent: text });

function label(file) {
  if (file === 'best.json') return 'Best on the test lands';
  const n = Number(file.replace('.json', ''));
  return n === 0 ? 'Before any training' : `After ${decisions(n)}`;
}

async function chooseRun(name) {
  const run = runs.find((r) => r.name === name) ?? runs[0];
  $('run').value = run.name;
  const first = run.replays.includes('best.json') ? ['best.json'] : [];
  $('ride').replaceChildren(
    ...first.map((f) => option(f, label(f))),
    ...(run.policy ? [option(LIVE, 'Live, on a new land')] : []),
    ...run.replays.filter((f) => f !== 'best.json').reverse().map((f) => option(f, label(f))),
  );
  await chooseRide($('ride').value);
}

async function chooseRide(file) {
  const base = `runs/${encodeURIComponent($('run').value)}`;
  try {
    if (file === LIVE) {
      const { policy, score } = await load(`${base}/policy.json`), driver = driveWith(Policy.from(policy));
      begin(null, driver, Math.floor(Math.random() * 2 ** 32));
      say(`It has never seen this land. On the test lands it averages ${signed(score.points, 1)} points per second at ${score.kmh.toFixed(0)} km/h.`);
    } else {
      const recording = await load(`${base}/replays/${file}`);
      begin(new Replay(recording), null, recording.seed);
      say(`${signed(recording.points)} points in ${Math.round(recording.seconds)} seconds. Average ${recording.kmh.toFixed(0)} km/h, top ${recording.topKmh.toFixed(0)} km/h, ${recording.tricks} tricks landed, ${recording.bails} bailed.`);
    }
  } catch (error) {
    console.error(error);
    say(error.message, true);
  }
}

// ---- The ride ----

function begin(nextReplay, driver, seed) {
  engine.scene?.clear();
  replay = nextReplay;
  pilot = (replay ?? driver).pilot;
  // Always a fair afternoon, so that every ride is easy to see.
  game = buildGame({ seed, driver: pilot, weather: { hour: 15, change: Infinity } });
  game.horde.spawning = game.skies.running = false;
  (replay ?? driver).begin(game);
  const { scene, hero, eyes, tricks } = game;
  rider = scene.create({ name: 'Rider', components: [new Rider({ hero, eyes, tricks })] }).get(Rider);
  chase = eyes.entity.add(new Chase({ hero, camera: eyes.camera }));
  eyes.motion = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.25 : 1;
  eyes.pitch = -0.12;
  tricks.onTrick = (names) => announce(names.join(' + '));
  tricks.onLanded = ({ names, gain }) => announce(names.join(' + '), `+${Math.round(gain * 3.6)} km/h`);
  tricks.onBail = () => announce('Bailed', '', true);
  $('trick').classList.remove('on');
  speeds = replay ? Array.from({ length: replay.length + 1 }, (_, n) => replay.speedAt(n)) : [];
  points = 0;
  $('chart').classList.toggle('live', !replay);
  $('chart').tabIndex = replay ? 0 : -1;
  $('deck').hidden = false;
  view(outside);
  engine.setScene(scene);
  setTempo();
  pause(false);
}

function view(fromOutside) {
  outside = fromOutside;
  const { hands, tricks } = game;
  chase.enabled = outside;
  chase.cut();
  tricks.close = !outside;
  rider.shown = outside;
  rider.entity.active = outside;
  hands.enabled = !outside;
  hands.right.active = !outside;
  if (outside) hands.left.active = false;
  $('camera').textContent = outside ? 'First person' : 'From behind';
}

function pause(on) {
  engine.paused = on;
  $('play').textContent = on ? 'Play' : 'Pause';
}

function seek(n) {
  if (!replay) return;
  replay.seek(Math.round(n));
  chase.cut();
  game.tricks._up.set(0, 1, 0);
}

const setTempo = () => { game.scene.timeScale = Number($('tempo').value); };

function announce(text, detail = '', failed = false) {
  const line = document.createElement('span');
  line.textContent = detail;
  $('trick').replaceChildren(text, ...(detail ? [line] : []));
  $('trick').classList.toggle('failed', failed);
  $('trick').classList.add('on');
  clearTimeout(trickTimer);
  trickTimer = setTimeout(() => $('trick').classList.remove('on'), 1200);
}

// ---- The chart: speed over time, against the speed that is worth nothing ----

const TOP = 150, WINDOW = 600;

function drawChart(now) {
  const canvas = $('chart'), scale = devicePixelRatio, w = Math.round(canvas.clientWidth * scale), h = Math.round(canvas.clientHeight * scale);
  if (!w) return;
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const c = canvas.getContext('2d'), from = replay ? 0 : Math.max(0, speeds.length - WINDOW), length = replay ? speeds.length : WINDOW;
  const x = (n) => ((n - from) / (length - 1)) * w, y = (kmh) => h - (Math.min(kmh, TOP) / TOP) * h, par = y(PAR);
  c.clearRect(0, 0, w, h);
  c.fillStyle = 'rgb(20 22 12 / 0.55)';
  c.fillRect(0, 0, w, h);
  const shape = new Path2D();
  shape.moveTo(x(from), par);
  for (let n = from; n < speeds.length; n++) shape.lineTo(x(n), y(speeds[n] * 3.6));
  shape.lineTo(x(speeds.length - 1), par);
  for (const [color, top, height] of [['#b7cf6a', 0, par], ['#e58a6b', par, h - par]]) {
    c.save();
    c.beginPath();
    c.rect(0, top, w, height);
    c.clip();
    c.fillStyle = color;
    c.fill(shape);
    c.restore();
  }
  c.fillStyle = '#f6f0dd';
  c.fillRect(0, Math.round(par), w, scale);
  c.font = `${12 * scale}px Candara, Optima, sans-serif`;
  c.shadowColor = 'rgb(20 22 12)';
  c.shadowBlur = 4 * scale;
  c.fillText(`${PAR} km/h`, 6 * scale, par - 5 * scale);
  c.shadowBlur = 0;
  if (replay) c.fillRect(Math.round(x(now)) - scale, 0, 2 * scale, h);
}

const shown = {};
function update(id, value) {
  if (shown[id] === value) return;
  shown[id] = value;
  $(id).textContent = value;
}

function onFrame() {
  if (!game) return;
  const now = Math.min(pilot.count, replay?.length ?? Infinity), speed = game.hero.speedOverGround;
  if (!replay) {
    while (speeds.length < pilot.count) { speeds.push(speed); points += pointsAt(speed) * DECISION_TIME; }
  } else if (shown.count !== now) {
    shown.count = now;
    points = 0;
    for (let n = 0; n < now; n++) points += pointsAt(speeds[n]) * DECISION_TIME;
  }
  const rate = Math.round(speed * 3.6) - PAR;
  update('kmh', String(Math.round(speed * 3.6)));
  update('rate', `${signed(rate)} points per second`);
  $('rate').className = rate < 0 ? 'loss' : 'gain';
  update('total', `${signed(points)} in total`);
  update('action', `Decides: ${describe(pilot.action)}`);
  $('chart').setAttribute('aria-valuenow', String(Math.round(now * DECISION_TIME)));
  $('chart').setAttribute('aria-valuetext', `${Math.round(now * DECISION_TIME)} seconds, ${Math.round(speed * 3.6)} km/h`);
  drawChart(now);
  if (replay?.over && !engine.paused) pause(true);
}

function setupPage() {
  $('choose').addEventListener('submit', (e) => e.preventDefault());
  $('run').addEventListener('change', () => chooseRun($('run').value));
  $('ride').addEventListener('change', () => chooseRide($('ride').value));
  $('play').addEventListener('click', () => {
    if (replay?.over) seek(0);
    pause(!engine.paused);
  });
  $('again').addEventListener('click', () => {
    if (replay) { seek(0); pause(false); } else chooseRide(LIVE);
  });
  $('camera').addEventListener('click', () => view(!outside));
  $('tempo').addEventListener('change', setTempo);
  const chart = $('chart'), jump = (e) => {
    const box = chart.getBoundingClientRect();
    seek(((e.clientX - box.left) / box.width) * (speeds.length - 1));
  };
  chart.addEventListener('pointerdown', (e) => { if (replay) { chart.setPointerCapture(e.pointerId); jump(e); } });
  chart.addEventListener('pointermove', (e) => { if (chart.hasPointerCapture(e.pointerId)) jump(e); });
  chart.addEventListener('keydown', (e) => {
    const by = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
    if (by && replay) { e.preventDefault(); seek(pilot.count + by); }
  });
}

try {
  let quality = 'medium';
  try { quality = localStorage.getItem('tallgrass.quality') ?? quality; } catch { /* Storage is blocked. */ }
  engine = new Engine({ canvas: $('view'), renderer: { quality: ['low', 'medium', 'high'].includes(quality) ? quality : 'medium', shadowDistance: 70 } });
  engine.audio.muted = true;
  engine.onFrame = onFrame;
  setupPage();
  runs = await load('runs.json').catch(() => { throw new Error('This page needs the project’s own web server. Run "npm start" in the project folder.'); });
  if (!runs.length) throw new Error('No agent has been trained yet. Run "npm run train" in the project folder, then reload this page.');
  $('run').replaceChildren(...runs.map((r) => option(r.name, r.name)));
  await chooseRun(new URLSearchParams(location.search).get('run'));
  engine.start();
  // For poking around in the console.
  window.watch = { engine, get game() { return game; }, get replay() { return replay; }, get pilot() { return pilot; }, seek, view, pause };
} catch (error) {
  console.error(error);
  say(error.message, true);
}
