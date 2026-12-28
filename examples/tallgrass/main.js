import { Engine } from '../../src/index.js';
import { buildGame } from './game.js';
import { PlayerInput } from './player.js';
import { sounds } from './effects.js';
import { BRANDS, Purse } from './shop.js';
import { Music, parseLink, searchLink } from './music.js';
import { $, el, updater } from './page.js';
import { Online } from './race/online.js';
import { hourOf } from './race/rules.js';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const kmh = (speed) => Math.round(speed * 3.6);
const WEAPON = { pistol: 'Pistol', sword: 'Sword', sniper: 'Sniper', bazooka: 'Bazooka' };

/** Browsers can block storage, in private windows for example. The game works without it. */
const store = {
  get(key) { try { return localStorage.getItem(`tallgrass.${key}`); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(`tallgrass.${key}`, value); } catch { /* not saved */ } },
};

const quality = ['low', 'medium', 'high'].includes(store.get('quality')) ? store.get('quality') : 'medium';
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const purse = new Purse(store);
const music = new Music({ mount: $('player'), store, onChange: showMusic });

let engine, game, controls, online, state = 'loading', topSpeed = 0, toastTimer = 0, trickTimer = 0, pain = 0, atStall = false;
/** 'solo' or 'race'. A race is a game without strawmen, with weapons of its own, and nobody can pause it. */
let mode = 'solo';
/** True when a screen was opened in the middle of play, so that closing it goes straight back. */
let fromPlay = false;
const told = new Set();

function setState(next) {
  state = document.body.dataset.state = next;
  engine.input.suspended = next !== 'playing';
  engine.paused = next === 'paused' && mode !== 'race';
  if (next !== 'playing') engine.input.unlockPointer();
}

function toast(text, seconds = 4) {
  $('toast').textContent = text;
  $('toast').classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('on'), seconds * 1000);
}

/** Shows a hint the first time it is useful, and never again in this visit. */
function hint(key, text, seconds) {
  if (told.has(key)) return;
  told.add(key);
  toast(text, seconds);
}

/** Names the trick in big letters for a moment. */
function announce(text, detail = '', failed = false) {
  $('trick').replaceChildren(text, ...(detail ? [el('span', {}, detail)] : []));
  $('trick').classList.toggle('failed', failed);
  $('trick').classList.add('on');
  clearTimeout(trickTimer);
  trickTimer = setTimeout(() => $('trick').classList.remove('on'), 1700);
}

/** Shows around the crosshair that an attack was a hit. */
function flashMark(strong = false) {
  const mark = $('mark');
  mark.classList.remove('on');
  mark.classList.toggle('killed', strong);
  void mark.getBoundingClientRect(); // Restarts the animation.
  mark.classList.add('on');
}

/**
 * With `next`, the time of day carries over from the game before, and so does the flashlight. `race` is for a race:
 * `{ seed, lane, length }`.
 */
function newGame({ next = false, race = null } = {}) {
  const last = next ? game : null;
  engine.scene?.clear();
  mode = document.body.dataset.mode = race ? 'race' : 'solo';
  game = buildGame(race ? { ...race, weather: { hour: hourOf(race.seed), change: Infinity } } : { weather: last?.skies.memory });
  const { scene, player, hero, eyes, hands, horde, tricks, flashlight } = game;
  flashlight.on = last?.flashlight.on ?? false;
  controls = game.controls = player.add(new PlayerInput({ hero, eyes, hands, tricks, flashlight }));
  if (race) horde.spawning = game.skies.running = false;
  controls.sensitivity = Number($('mouse').value);
  eyes.motion = calm ? 0.25 : 1;
  hands.brand = purse.brand;
  topSpeed = pain = 0;

  hero.onHurt = (amount) => {
    pain = Math.min(1, pain + amount / 28);
    eyes.shake(0.5);
    sounds.hurt(engine.audio);
  };
  hero.onFall = () => scene.after(1.6, fallen);
  hands.onHit = ({ killed, head }) => flashMark(killed || head);
  hands.onParry = () => {
    announce('Parried');
    hint('riposte', 'It’s off balance. Until it recovers, every hit does double damage.', 5);
  };
  horde.onFell = (total, strawman) => {
    purse.earn(strawman.size > 1.2 ? 15 : 5);
    if (total === 1) hint('sword', 'Speed adds to a sword cut. Try one at the end of a glide.', 5);
    if (total === 4) hint('smoke', 'Quiet for a moment? Press F for a smoke, then hold F to inhale.', 5);
  };
  tricks.onTrick = (names) => announce(names.join(' + '));
  tricks.onLanded = ({ names, gain }) => {
    purse.earn(names.length);
    announce(names.join(' + '), `+${kmh(gain)} km/h`);
  };
  tricks.onBail = () => announce('Bailed', '', true);
  game.skyway.onThrow = (n, gain) => announce(`Sky ${n} of 3`, `+${kmh(gain)} km/h`);
  engine.setScene(scene);
}

// ---- Screens ----

function show(name) {
  for (const id of ['home', 'race', 'shop', 'music']) $(id).hidden = id !== name;
  $('panel').scrollTop = 0;
}

/** Without `primary`, the text of the main button, it is the main menu. `leave` is the text of the way back to there. */
function showHome({ heading, message, results = [], primary = '', restart = false, leave = 'Main menu' }) {
  $('heading').textContent = heading;
  $('message').textContent = message;
  $('results').hidden = !results.length;
  $('results').replaceChildren(...results.map(([label, value]) => el('div', {}, el('dt', {}, label), el('dd', {}, value))));
  $('primary').textContent = primary;
  $('modes').hidden = primary !== '';
  $('primary').hidden = $('toMenu').hidden = primary === '';
  $('toMenu').textContent = leave;
  $('openMusic').hidden = false;
  $('restart').hidden = !restart;
  $('keys').open = primary !== '';
  show('home');
  (primary ? $('primary') : $('raceMode')).focus({ preventScroll: true });
}

/** Opens the shop or the music screen, from play or from a menu. */
function open(name) {
  fromPlay = state === 'playing';
  if (fromPlay) setState('paused');
  if (name === 'shop') showShop();
  else showMusic();
  show(name);
  (name === 'shop' ? $('leaveShop') : $('link')).focus({ preventScroll: true });
}

function back() {
  if (fromPlay) play();
  else { show('home'); $('openMusic').focus({ preventScroll: true }); }
}

function title() {
  newGame();
  game.eyes.showcase = !calm;
  game.horde.spawning = game.skies.running = false;
  game.hands.right.active = false;
  setState('title');
  showHome({
    heading: 'Tallgrass',
    message: 'A mountainside of grass that only ever goes down.',
  });
}

// ---- Races ----

/** The screen before and after a race. The address remembers it, so that the link for a friend leads straight here. */
function lobby() {
  engine.paused = false;
  setState('lobby');
  game.eyes.showcase = !calm;
  game.hands.right.active = false;
  history.replaceState(null, '', '#race');
  show('race');
  online.draw();
  ($('joinForm').hidden ? $('ready') : $('riderName')).focus({ preventScroll: true });
}

/** Leaves the race and the room, and goes back to the main menu. */
function leaveRace() {
  online.leave();
  history.replaceState(null, '', location.pathname);
  title();
}

/** Builds the land of a race, with the player at the start. */
function beginRace({ seed, length }, { lane }) {
  newGame({ race: { seed, lane, length } });
  fromPlay = false;
  setState('playing');
  document.activeElement?.blur();
  capture();
  return game;
}

function play() {
  if (state === 'fallen') newGame({ next: true });
  if (state !== 'paused') {
    game.eyes.showcase = false;
    game.horde.spawning = game.skies.running = true;
    game.hands.right.active = true;
    hint('glide', 'Point yourself downhill and hold Shift to glide.', 6);
  }
  fromPlay = false;
  setState('playing');
  document.activeElement?.blur();
  capture();
}

async function capture() {
  const captured = await engine.input.lockPointer();
  // Whoever didn't press the button that started the race has to click once before the browser hands over the mouse.
  if (!captured && state === 'playing' && mode === 'race') toast('Click the field to steer with the mouse. Hold Shift to glide.', 6);
  else if (!captured && state === 'playing') hint('capture', 'Your browser didn\u2019t capture the mouse. Click the field to try again, or push the cursor to an edge to turn.', 7);
}

function pause() {
  if (state !== 'playing' || game.hero.fallen) return;
  setState('paused');
  if (mode === 'race') {
    const through = online.race?.time != null;
    showHome({
      heading: through ? 'You\u2019re through' : 'Still racing', message: through ? 'The others are still on their way.' : 'The race goes on while this is open.',
      primary: 'Keep riding', leave: through ? 'Leave the race' : 'Give up the race',
    });
  }
  else showHome({ heading: 'Paused', message: `${plural(game.horde.felled, 'strawman', 'strawmen')} felled so far.`, primary: 'Resume', restart: true });
}

function fallen() {
  const { felled } = game.horde, best = Number(store.get('best')) || 0, d = game.hero.distance;
  if (felled > best) store.set('best', String(felled));
  setState('fallen');
  showHome({
    heading: 'The field has you',
    message: felled > best && best > 0 ? 'Your best yet.' : 'The grass closes over, and the wind goes on.',
    results: [
      ['Strawmen felled', String(felled)],
      ['Most in one go', String(Math.max(best, felled))],
      ['Tricks landed', String(game.tricks.landed)],
      ['Ground covered', d < 1000 ? `${Math.round(d)} m` : `${(d / 1000).toFixed(1)} km`],
      ['Top speed', `${kmh(topSpeed)} km/h`],
    ],
    primary: 'Play again',
  });
}

// ---- Shop ----

function showShop() {
  $('purse').textContent = `You have ${plural(purse.coins, 'coin', 'coins')}. Strawmen drop 5 each, big ones 15, and every trick you land earns 1.`;
  $('brands').replaceChildren(...BRANDS.map((b) => {
    const owned = purse.owned.has(b.id), chosen = purse.brand === b, short = b.price - purse.coins;
    const picture = el('div', { className: 'cigarette' }, el('i'), el('i'), el('i'));
    picture.setAttribute('aria-hidden', 'true');
    for (const [k, v] of Object.entries({ '--tip': b.tip ?? b.paper, '--paper': b.paper, '--long': b.length, '--wide': b.width })) picture.style.setProperty(k, v);
    const button = el('button', { type: 'button', className: owned ? 'quiet' : '' }, chosen ? 'In your pocket' : owned ? 'Take these' : `Buy for ${b.price}`);
    button.disabled = chosen || (!owned && short > 0);
    button.setAttribute('aria-label', `${button.textContent}: ${b.name}`);
    button.addEventListener('click', () => {
      if (!purse.choose(b.id)) return;
      if (!owned) sounds.coin(engine.audio);
      game.hands.brand = purse.brand;
      showShop();
      $('leaveShop').focus({ preventScroll: true });
      hint('light', `Press F to light a ${b.name}.`, 5);
    });
    return el('li', {}, picture, el('div', {}, el('h2', {}, b.name), el('p', {}, b.note, ...(!owned && short > 0 ? [` You need ${short} more.`] : []))), button);
  }));
}

// ---- Music ----

function showMusic() {
  const { tracks, current, playing, problem } = music;
  $('toggle').textContent = playing ? 'Pause' : 'Play';
  $('toggle').disabled = $('previous').disabled = $('next').disabled = !tracks.length;
  $('stop').hidden = current < 0;
  $('status').textContent = problem || (playing && music.now ? `Playing: ${music.now}` : '');
  $('status').classList.toggle('problem', problem !== '');
  $('tracks').replaceChildren(...tracks.map((t, i) => {
    const pick = el('button', { type: 'button', className: 'track' }, t.title), drop = el('button', { type: 'button', className: 'drop' }, 'Remove');
    if (i === current) pick.setAttribute('aria-current', 'true');
    pick.addEventListener('click', () => music.play(i));
    drop.setAttribute('aria-label', `Remove ${t.title}`);
    drop.addEventListener('click', () => { music.remove(i); $('link').focus({ preventScroll: true }); });
    return el('li', {}, pick, drop);
  }));
  $('noTracks').hidden = tracks.length > 0;
}

function setupMusic() {
  const label = () => { $('add').textContent = parseLink($('link').value) || !$('link').value.trim() ? 'Add and play' : 'Search YouTube'; };
  $('link').addEventListener('input', label);
  $('addForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const text = $('link').value;
    if (!text.trim()) return;
    const index = music.add(text);
    if (index >= 0) {
      $('link').value = '';
      music.play(index);
    } else {
      // Searching inside the game would take a key from Google, so it happens on YouTube's own page.
      window.open(searchLink(text), '_blank', 'noopener');
      $('status').classList.remove('problem');
      $('status').textContent = 'Pick a song on YouTube, copy its link and paste it here.';
      $('link').select();
    }
    label();
  });
  $('toggle').addEventListener('click', () => music.toggle());
  $('previous').addEventListener('click', () => music.skip(-1));
  $('next').addEventListener('click', () => music.skip(1));
  $('stop').addEventListener('click', () => music.stop());
  $('volume').value = music.volume;
  $('volume').addEventListener('input', () => music.setVolume(Number($('volume').value)));
}

// ---- Every frame ----

const update = updater();

function onFrame(dt) {
  const { hero, hands, horde, scene, kiosks } = game, speed = hero.speedOverGround;
  if (mode === 'race') online.onFrame(dt);
  if (state === 'playing') {
    const fast = hero.gliding && speed > 3;
    update('gliding', fast, (on) => $('pace').classList.toggle('on', on));
    if (fast) update('pace', kmh(speed), (n) => { $('pace').textContent = `${n} km/h`; });
    update('weapon', hands.holding, (w) => {
      $('name').textContent = WEAPON[w];
      $('rounds').hidden = w === 'sword';
      $('sight').classList.toggle('sword', w === 'sword');
    });
    update('rounds', `${hands.shots}/${hands.most}`, () => { $('left').textContent = hands.shots; $('most').textContent = `/ ${hands.most}`; });
    update('aiming', hands.aim > 0.5, (on) => $('sight').classList.toggle('aiming', on));
    update('gap', Math.round(7 + hands._recoil * 14 + Math.min(speed, 14) * 0.6), (gap) => $('sight').style.setProperty('--gap', `${gap}px`));
    update('scoped', hands.scoped, (on) => { $('scope').hidden = !on; });
    // In a race: what else is at hand.
    const other = mode === 'race' ? hands.slots.find((w) => w && w !== hands.holding) : null;
    update('spare', other ?? '', (w) => { $('spare').hidden = !w; $('spareName').textContent = WEAPON[w] ?? ''; });
    if (hero.wading && hero.gliding) hint('pond', 'A pond takes half of your speed. Go around it, or jump over.', 5);
    // Not worth covering another hint for.
    else if (hero.gliding && speed > 14 && game.skyway.nearest < 45 && !$('toast').classList.contains('on')) {
      hint('sky', 'Jump right at the lip of a ramp to reach the platforms in the sky. Each one throws you where you look, so look at the next.', 8);
    }
  }
  if (state === 'playing' && mode === 'solo') {
    topSpeed = Math.max(topSpeed, speed);
    pain = Math.max(0, pain - dt * 1.3);
    update('felled', horde.felled, (n) => { $('count').textContent = n; });
    update('coins', purse.coins, (n) => { $('coins').textContent = n; });
    update('health', Math.ceil(hero.health), (h) => {
      $('health').firstElementChild.style.transform = `scaleX(${h / 100})`;
      $('health').classList.toggle('low', h <= 30);
      $('health').setAttribute('aria-valuenow', h);
    });
    if (hands.holding === 'sword') hint('parry', 'Press the right mouse button just as a strawman jabs, and the sword turns its fork aside.', 6);
    if (hero.gliding && speed > 9) hint('trick', 'Press E to pop the board and flip it. Hold A, S or D for other flips, and land clean for speed.', 7);
    atStall = !hero.gliding && !hero.fallen && kiosks.nearest(hero.body.position).distance < 3.4;
    update('stall', atStall, (on) => { $('prompt').hidden = !on; });
    if (game.flashlight.on) told.add('dark');
    else if (game.skies.dark) hint('dark', 'It’s getting dark. Press T for your flashlight.', 6);
  }
  update('pain', state === 'playing' ? Math.round(Math.max(pain, hero.health < 30 ? 0.35 : 0) * 50) / 50 : 0, (v) => { $('pain').style.opacity = v; });
  if ($('colliders').checked) {
    engine.renderer.debug.physics(scene.physics);
    const s = engine.renderer.stats, p = scene.physics;
    $('stats').textContent = [
      `${engine.fps.toFixed(0)} fps, ${engine.cpuMs.toFixed(1)} ms CPU`,
      `${s.width} x ${s.height} (${Math.round(engine.renderer.renderScale * 100)}% resolution)`,
      `${s.drawCalls} draw calls, ${s.instances} objects`,
      `${Math.round(s.triangles / 1000)}k triangles`,
      `${p.bodies.length} bodies, ${p.contacts.size} contacts, ${p.joints.length} joints`,
    ].join('\n');
  }
}

function setupPage() {
  Object.assign(engine.input.actions, {
    glide: ['ShiftLeft', 'ShiftRight', 'Pad6'], aim: ['Mouse2', 'Pad4'], smoke: ['KeyF', 'Pad2'], trick: ['KeyE', 'Pad3'],
  });
  online = new Online({ store, engine, begin: beginRace, ended: lobby, announce, hint, mark: flashMark });
  $('raceMode').addEventListener('click', lobby);
  $('leaveRace').addEventListener('click', leaveRace);
  $('soloMode').addEventListener('click', play);
  $('toMenu').addEventListener('click', () => {
    if (mode !== 'race') { title(); return; }
    online.quit();
    lobby();
  });
  $('primary').addEventListener('click', play);
  $('restart').addEventListener('click', () => { newGame(); state = 'title'; play(); });
  $('openMusic').addEventListener('click', () => open('music'));
  $('leaveShop').addEventListener('click', back);
  $('leaveMusic').addEventListener('click', back);
  setupMusic();

  addEventListener('keydown', (e) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code === 'Escape') {
      if (state === 'playing') pause();
      else if (!$('shop').hidden || !$('music').hidden) back();
      else if (state === 'paused') play();
    } else if (state === 'playing' && !game.hero.fallen) {
      if (e.code === 'KeyM') { e.preventDefault(); open('music'); } // Or the letter would land in the text box.
      if (e.code === 'KeyN') music.skip(1);
      if (e.code === 'KeyE' && atStall) open('shop');
    }
  });
  // While the mouse is captured, the browser keeps Escape to itself and just lets the mouse go.
  let captured = false;
  document.addEventListener('pointerlockchange', () => {
    if (captured && !engine.input.pointerLocked) pause();
    captured = engine.input.pointerLocked;
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  $('view').addEventListener('pointerdown', () => { if (state === 'playing' && !engine.input.pointerLocked) capture(); });

  $('quality').value = quality;
  $('quality').addEventListener('change', () => { store.set('quality', $('quality').value); location.reload(); });
  $('sound').checked = store.get('sound') !== 'off';
  engine.audio.muted = !$('sound').checked;
  $('sound').addEventListener('change', () => {
    engine.audio.muted = !$('sound').checked;
    store.set('sound', $('sound').checked ? 'on' : 'off');
  });
  $('mouse').value = Number(store.get('mouse')) || 1;
  $('mouse').addEventListener('input', () => {
    controls.sensitivity = Number($('mouse').value);
    store.set('mouse', $('mouse').value);
  });
  $('colliders').addEventListener('change', () => { $('stats').hidden = !$('colliders').checked; });
}

try {
  engine = new Engine({ canvas: $('view'), renderer: { quality, shadowDistance: 70 } });
  engine.onFrame = onFrame;
  setupPage();
  title();
  if (location.hash === '#race') lobby();
  engine.start();
  // For poking around in the console.
  window.game = { engine, music, purse, online, get now() { return game; }, play, pause };
} catch (error) {
  console.error(error);
  document.body.dataset.state = 'error';
  $('heading').textContent = 'This browser can\u2019t run the game';
  $('message').textContent = error.message;
}
