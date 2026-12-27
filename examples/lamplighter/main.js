import { Engine, Camera, RigidBody } from '../../src/index.js';
import { buildLevel } from './level.js';
import { FollowCamera, PlayerInput } from './player.js';
import { Autopilot } from './autopilot.js';

const $ = (id) => document.getElementById(id);
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const formatTime = (s) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

/** Browsers can block storage, in private windows for example. The game works without it. */
const store = {
  get(key) { try { return localStorage.getItem(`lamplighter.${key}`); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(`lamplighter.${key}`, value); } catch { /* not saved */ } },
};

const quality = ['low', 'medium', 'high'].includes(store.get('quality')) ? store.get('quality') : 'medium';
/** Opening the page with ?bot lets the computer play. */
const bot = new URLSearchParams(location.search).has('bot');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

let engine, level, follow, state = 'loading', time = 0, toastTimer = 0;

function setState(next) {
  state = document.body.dataset.state = next;
  engine.input.suspended = next !== 'playing';
  engine.paused = next === 'paused';
  if (next !== 'playing') engine.input.unlockPointer();
}

function toast(text, seconds = 3) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), seconds * 1000);
}

function newRun() {
  engine.scene?.clear();
  level = buildLevel({
    onLamp(lit, total) {
      showLamps(lit, total);
      toast(lit === total ? 'Every lamp is lit. The gate is open.' : `${plural(total - lit, 'lamp')} to go`, 2);
    },
    onSpark: showSparks,
    onFall: () => toast('Back to the last lamp', 1.6),
    onLocked: (dark) => toast(`The gate is shut. ${plural(dark, 'lamp')} still dark.`),
    onWin: () => setTimeout(finish, 900),
  });
  const { scene, player } = level;
  follow = new FollowCamera({ target: player, touchLook: { dx: 0, dy: 0 } });
  scene.create({ name: 'Camera', components: [new Camera({ fov: 58, near: 0.15, far: 420 }), follow] });
  player.add(new PlayerInput(follow));
  engine.setScene(scene);
  time = 0;
  showLamps(0, level.lamps.length);
  showSparks(0, level.sparkTotal);
}

function showLamps(lit, total) {
  $('lamps').replaceChildren(...Array.from({ length: total }, (_, i) => {
    const pip = document.createElement('i');
    pip.classList.toggle('lit', i < lit);
    return pip;
  }));
}

function showSparks(count, total) { $('sparks').textContent = `${count} of ${total} sparks`; }

function showPanel({ heading, message, results = [], primary, restart = false }) {
  $('heading').textContent = heading;
  $('message').textContent = message;
  $('results').hidden = !results.length;
  $('results').replaceChildren(...results.map(([label, value]) => {
    const row = document.createElement('div'), dt = document.createElement('dt'), dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    row.append(dt, dd);
    return row;
  }));
  $('primary').textContent = primary;
  $('primary').hidden = false;
  $('restart').hidden = !restart;
  $('primary').focus({ preventScroll: true });
}

function title() {
  newRun();
  follow.showcase = !calm;
  follow.yaw = 0.7;
  follow.distance = 11;
  setState('title');
  showPanel({
    heading: 'Lamplighter',
    message: `Dusk is settling on the old causeway. Roll across it, light all ${level.lamps.length} lamps, and the gate at the far end will open.`,
    primary: 'Play',
  });
}

function play() {
  if (state === 'won') newRun();
  if (state !== 'paused') {
    follow.showcase = false;
    follow.yaw = 0;
    follow.distance = 8.5;
    time = 0;
    toast(matchMedia('(pointer: coarse)').matches ? 'Use the stick to roll. Drag anywhere else to look.' : 'Roll with W A S D. Space jumps.', 5);
  }
  if (bot && !level.player.get(Autopilot)) {
    level.player.remove(level.player.get(PlayerInput));
    level.player.add(new Autopilot());
  }
  setState('playing');
  document.activeElement?.blur();
  if (matchMedia('(pointer: fine)').matches) engine.input.lockPointer();
}

function pause() {
  if (state !== 'playing' || level.won) return;
  setState('paused');
  showPanel({ heading: 'Paused', message: `${plural(level.lamps.filter((l) => l.lit).length, 'lamp')} lit so far.`, primary: 'Resume', restart: true });
}

function finish() {
  const best = Number(store.get('best')) || Infinity, isBest = time < best;
  if (isBest && !bot) store.set('best', String(time));
  setState('won');
  showPanel({
    heading: 'The road is lit',
    message: isBest && best < Infinity ? 'A new best time.' : 'Travelers will find their way tonight.',
    results: [
      ['Time', formatTime(time)],
      ['Best', formatTime(Math.min(best, time))],
      ['Sparks', `${level.sparks} of ${level.sparkTotal}`],
    ],
    primary: 'Play again',
  });
}

function onFrame(dt) {
  if (state === 'playing') {
    if (!level.won) time += dt;
    $('time').textContent = formatTime(time);
    if (engine.input.wasPressed('KeyR') && !level.won) {
      const rb = level.player.get(RigidBody);
      rb.velocity.set(0, 0, 0);
      rb.angularVelocity.set(0, 0, 0);
      rb.teleport(level.checkpoint);
    }
  }
  if ($('colliders').checked) {
    engine.renderer.debug.physics(level.scene.physics);
    const s = engine.renderer.stats, p = level.scene.physics;
    $('stats').textContent = [
      `${engine.fps.toFixed(0)} fps, ${engine.cpuMs.toFixed(1)} ms CPU`,
      `${s.width} x ${s.height} (${Math.round(engine.renderer.renderScale * 100)}% resolution)`,
      `${s.drawCalls} draw calls, ${s.instances} objects`,
      `${Math.round(s.triangles / 1000)}k triangles`,
      `${p.bodies.length} bodies, ${p.contacts.size} contacts, ${p.joints.length} joints`,
    ].join('\n');
  }
}

function setupTouch() {
  const { input } = engine, stick = $('stick'), knob = stick.firstElementChild;
  $('touch').hidden = !matchMedia('(pointer: coarse)').matches;
  let stickId = null, lookId = null, lastX = 0, lastY = 0;

  const steer = (e) => {
    const r = stick.getBoundingClientRect(), half = r.width / 2;
    let x = (e.clientX - r.left - half) / half, y = (e.clientY - r.top - half) / half;
    const l = Math.max(1, Math.hypot(x, y));
    x /= l; y /= l;
    input.virtual.moveX = x;
    input.virtual.moveY = -y;
    knob.style.transform = `translate(${x * half * 0.6}px, ${y * half * 0.6}px)`;
  };
  const release = () => {
    stickId = null;
    input.virtual.moveX = input.virtual.moveY = 0;
    knob.style.transform = '';
  };
  stick.addEventListener('pointerdown', (e) => { stickId = e.pointerId; stick.setPointerCapture(e.pointerId); steer(e); });
  stick.addEventListener('pointermove', (e) => { if (e.pointerId === stickId) steer(e); });
  stick.addEventListener('pointerup', release);
  stick.addEventListener('pointercancel', release);

  const view = engine.canvas;
  view.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch') return;
    [lookId, lastX, lastY] = [e.pointerId, e.clientX, e.clientY];
  });
  view.addEventListener('pointermove', (e) => {
    if (e.pointerId !== lookId || state !== 'playing') return;
    follow.touchLook.dx += (e.clientX - lastX) * 1.6;
    follow.touchLook.dy += (e.clientY - lastY) * 1.6;
    [lastX, lastY] = [e.clientX, e.clientY];
  });
  $('hop').addEventListener('pointerdown', () => input.setButton('Space', true));
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) $('hop').addEventListener(type, () => input.setButton('Space', false));
  $('halt').addEventListener('click', pause);
}

function setupPage() {
  $('primary').addEventListener('click', play);
  $('restart').addEventListener('click', () => { newRun(); state = 'title'; play(); });
  addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && !e.repeat) state === 'paused' ? play() : pause();
  });
  // While the mouse is captured, the browser keeps Escape to itself and just lets the mouse go.
  let captured = false;
  document.addEventListener('pointerlockchange', () => {
    if (captured && !engine.input.pointerLocked) pause();
    captured = engine.input.pointerLocked;
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  $('view').addEventListener('click', () => {
    if (state === 'playing' && matchMedia('(pointer: fine)').matches) engine.input.lockPointer();
  });

  $('quality').value = quality;
  $('quality').addEventListener('change', () => { store.set('quality', $('quality').value); location.reload(); });
  $('sound').checked = store.get('sound') !== 'off';
  engine.audio.muted = !$('sound').checked;
  $('sound').addEventListener('change', () => {
    engine.audio.muted = !$('sound').checked;
    store.set('sound', $('sound').checked ? 'on' : 'off');
  });
  $('colliders').addEventListener('change', () => { $('stats').hidden = !$('colliders').checked; });
}

try {
  engine = new Engine({ canvas: $('view'), renderer: { quality, shadowDistance: 60 } });
  engine.onFrame = onFrame;
  setupPage();
  setupTouch();
  title();
  engine.start();
  window.game = { engine, get level() { return level; }, get follow() { return follow; }, play, pause };
} catch (error) {
  console.error(error);
  document.body.dataset.state = 'error';
  $('heading').textContent = 'This browser can’t run the game';
  $('message').textContent = error.message;
}
