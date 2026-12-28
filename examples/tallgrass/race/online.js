// The online race as the player sees it: joining, the lobby, the race itself and the results.
import { Vec3 } from '../../../src/index.js';
import { $, el, updater } from '../page.js';
import { sounds } from '../effects.js';
import { Battle } from './battle.js';
import { Link } from './link.js';
import { Finish, Rival, reportOf } from './rivals.js';
import { Pickups, Volley } from './weapons.js';
import { LENGTHS, LOCK, REPORTS, STARTING, byPlace, clockText, ordinal, progressAt } from './rules.js';

const HOSTING = {
  local: () => 'Only this computer can join right now. In the same Wi-Fi, stop the server with Ctrl+C and start it with "npm run host". For a friend elsewhere, put the game online: the README says how.',
  hosted: () => 'Send this address to your friend. It opens the race in their browser:',
  wifi: ({ links, note }) => note || `Your friend opens ${links.length > 1 ? 'one of these addresses' : 'this address'} in a browser, in the same Wi-Fi as you:`,
  online: ({ links, note }) => note || (links.length ? 'This link opens the game in your friend\u2019s browser. It is too slow for a good race: you will see each other lag.' : 'Making a link for your friend\u2026'),
};
/** `Ana, Ben and Cleo` */
const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);
const ATTACK = { sword: 'Sword', sniper: 'Sniper', bazooka: 'Rocket' };
/** Seconds between the end of the race and the results. */
const APPLAUSE = 2.5;

export class Online {
  link = null;
  /** The last word from the server about who is here. */
  room = null;
  /** The race this player is in, or null. */
  race = null;
  id = 0;

  /**
   * `begin(race, entry)` builds the land and returns the game, `ended()` goes back to the lobby, `announce(text, detail)`
   * shows big letters, `hint(key, text, seconds)` something worth knowing once, and `mark()` that an attack was a hit.
   */
  constructor({ store, engine, begin, ended, announce, hint, mark }) {
    Object.assign(this, { store, engine, begin, ended, announce, hint, mark });
    this._update = updater();
    this._problem = '';
    $('riderName').value = store.get('name') ?? '';
    $('joinForm').addEventListener('submit', (e) => { e.preventDefault(); this.join(); });
    $('length').replaceChildren(...Object.entries(LENGTHS).map(([value, meters]) => el('option', { value }, `${meters / 1000} km`)));
    $('length').addEventListener('change', () => this.link?.send({ t: 'length', value: $('length').value }));
    $('ready').addEventListener('click', () => this.link?.send({ t: 'ready', on: !this._me?.ready }));
    $('alone').addEventListener('click', () => this.link?.send({ t: 'start' }));
    // Counts down the seconds until the race begins.
    setInterval(() => { if (this.room?.startIn != null) this._say(); }, 200);
    this.draw();
  }

  join() {
    if (this.link) return;
    const name = $('riderName').value.trim();
    this.store.set('name', name);
    this._problem = '';
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/race`;
    this.link = new Link({ url, name });
    this.link.onMessage = (m) => this._hear(m);
    this.link.onState = (state, why) => this._linked(state, why);
    this.link.open();
  }

  /** Leaves the room. */
  leave() {
    const { link } = this;
    this.link = this.room = null;
    this._forget();
    link?.close();
    this.draw();
  }

  /** Gives up the race, but stays in the room. */
  quit() {
    if (this.race) this.link?.send({ t: 'quit', race: this.race.number });
    this._forget();
    this.draw();
  }

  _forget() {
    clearTimeout(this._over);
    clearTimeout(this._building);
    this._over = null;
    for (const rival of this.race?.rivals.values() ?? []) rival.entity?.destroy();
    this.race?.battle?.shots.clear();
    this.race = null;
    this._update('threat', '', () => { $('threat').hidden = true; });
    $('tags').replaceChildren();
    $('countdown').textContent = '';
  }

  _linked(state, why) {
    if (state === 'closed' && this.link) {
      const racing = this.race !== null;
      this.link = this.room = null;
      this._problem = why || 'There is no race server here. Whoever hosts the game starts it with "npm run host".';
      this._forget();
      if (racing) this.ended();
    }
    // A time that was measured while the connection was gone still counts.
    if (state === 'open') {
      this._sendTime();
      // By then it is known how long messages take.
      setTimeout(() => this.draw(), 1500);
    }
    this.draw();
  }

  _hear(m) {
    if (m.t === 'at') {
      if (this.race?.number === m.race) this.race.rivals.get(m.id)?.report(m.s);
    } else if (m.t === 'shot' || m.t === 'hit') {
      if (this.race?.number === m.race) this.race.battle?.hear(m);
    } else if (m.t === 'welcome') {
      // Another number means that the server gave the place away in the meantime.
      if (this.race && this.id !== m.id) { this._forget(); this.ended(); }
      this.id = m.id;
    } else if (m.t === 'race') {
      this._hearRace(m);
    } else if (m.t === 'room') {
      this.room = m;
      this._startAt = performance.now() + m.startIn;
      if (this.race && m.phase === 'lobby' && !this._over) {
        this._over = setTimeout(() => { this._forget(); this.draw(); this.ended(); }, this.race.game ? APPLAUSE * 1000 : 0);
      }
      this.draw();
    }
  }

  _hearRace(m) {
    const mine = m.entries.find((e) => e.id === this.id);
    if (!mine || mine.out) return;
    if (this.race?.number === m.number) {
      Object.assign(this.race, { at: m.at, entries: m.entries, gone: m.gone });
      this._carry();
      return;
    }
    this._forget();
    const race = (this.race = { ...m, game: null, rivals: new Map(), zero: null, count: Infinity, time: null, far: 0, before: 0, owed: 0 });
    this.draw();
    // Building the land takes a moment, so the page gets to say so first.
    this._building = setTimeout(() => {
      const game = this.begin(race, mine), { scene, start, terrain } = game, right = { x: -terrain.down.z, z: terrain.down.x };
      for (const e of race.entries) {
        if (e.id === this.id) continue;
        const rival = new Rival({ color: e.color, clock: () => this.clock, watcher: game.player }), x = start.x + right.x * e.lane, z = start.z + right.z * e.lane;
        scene.create({ name: 'Rival', components: [rival] });
        rival.place({ x, y: terrain.heightAt(x, z) + 0.95, z }, terrain.facing);
        rival.tag = el('div', {}, el('b', {}, e.name), el('span'));
        rival.tag.style.setProperty('--color', e.color);
        $('tags').append(rival.tag);
        race.rivals.set(e.id, rival);
      }
      scene.create({ name: 'Finish', components: [new Finish({ start, length: race.length })] });
      // Whoever left, or can't be heard any more, is in nobody's way.
      const by = new Vec3();
      game.hero.riders = (visit) => {
        for (const e of race.entries) {
          const rival = race.rivals.get(e.id);
          if (rival?.solid && !e.out) visit(rival.now(by), rival.hero.body.velocity);
        }
      };
      game.controls.held = true;
      race.game = game;
      this._arm(race);
      this.link?.send({ t: 'loaded', race: race.number });
    }, 40);
  }

  // ---- Weapons ----

  _arm(race) {
    const { game } = race, { hands, effects, scene, player, pickups } = game;
    const battle = (race.battle = new Battle({
      race, id: this.id, game, rivals: race.rivals, clock: () => this.clock, send: (m) => this.link?.send({ ...m, race: race.number }),
    }));
    const volley = new Volley({ battle, effects });
    battle.parries = (kind) => hands.parries(kind);
    battle.onShot = (shot) => volley.launch(shot);
    battle.onLanded = (shot, how) => { volley.land(shot, how); this._tellHit(shot, how); };
    hands.onCut = (struck) => battle.cut(struck);
    hands.onFire = (kind, from, aim) => {
      const fired = battle.fire(kind, from, aim);
      if (!fired && race.time === null) this.announce('Nobody to follow', `within ${LOCK / 1000} km`, true);
      return fired;
    };
    // The one component the battle needs for its picture comes first, so that the shots are drawn where the riders are.
    scene.create({ name: 'Weapons', components: [new Pickups({ battle, items: pickups, focus: player }), volley] });
    this._carry();
  }

  /** Puts into the player's hands what the server says they have. */
  _carry() {
    const { race } = this, { battle, game } = race, item = battle?.item ?? null, before = game?.hands.item ?? null;
    if (!battle) return;
    game.hands.carry(item);
    if (!item || (before?.kind === item.kind && before.shots >= item.shots)) return;
    sounds.pickup(this.engine.audio);
    this.announce(item.kind === 'sniper' ? 'Sniper' : 'Bazooka', item.kind === 'sniper' ? `${item.shots} shots` : '1 rocket');
    if (item.kind === 'sniper') this.hint('sniper', 'Hold the right mouse button to aim. You keep gliding straight on while you look through the scope.', 6);
    else this.hint('bazooka', 'Look at a rider and click. The rocket follows them by itself.', 5);
  }

  /** Says in big letters what became of an attack, if this player had a part in it. */
  _tellHit({ by, at, kind }, how) {
    const nameOf = (id) => this.race?.entries.find((e) => e.id === id)?.name ?? 'Someone';
    if (how === 'missed') return;
    if (at === this.id) {
      if (how === 'hit') this.announce(`Hit by ${nameOf(by)}`, ATTACK[kind], true);
      else this.announce('Parried', `${ATTACK[kind]}, ${nameOf(by)}`);
    } else if (by === this.id) {
      if (how === 'hit') { this.mark(); this.announce(`You hit ${nameOf(at)}`, ATTACK[kind]); }
      else this.announce(`${nameOf(at)} parried it`, '', true);
    }
  }

  /** The ring that closes in on the middle of the view until an attack lands, and which rider a rocket would follow. */
  _threat({ battle, game }) {
    const { hands, eyes } = game, coming = battle.incoming, sword = hands.holding === 'sword';
    // A sword is there at once: a ring would only flash up.
    const threat = coming && coming.kind !== 'sword' ? coming : null;
    this._update('threat', threat ? `${threat.kind} ${sword}` : '', (on) => {
      $('threat').hidden = !on;
      if (on) $('threatText').textContent = `${ATTACK[threat.kind]}! ${sword ? 'Right mouse button when the ring is full' : 'Q for the sword'}`;
    });
    if (threat) {
      $('threatRing').style.transform = `scale(${(1 + threat.left * 1.6).toFixed(3)})`;
      this._update('ready', threat.ready, (now) => $('threat').classList.toggle('now', now));
      this._update('alarm', threat.ready ? 0 : Math.ceil(threat.left / 0.3), (n) => sounds.alarm(this.engine.audio, n === 0));
    } else this._update('alarm', -1, () => {});
    const locked = hands.holding === 'bazooka' && hands.item ? battle.target(eyes.entity.forward())?.id : undefined;
    for (const [id, { tag }] of battle.rivals) tag.classList.toggle('locked', id === locked);
  }

  /** Milliseconds since the start of the race. Below 0 before it. */
  get clock() {
    const { race, link } = this;
    if (!race || race.at === null) return -Infinity;
    // Until the start the two clocks are still being compared; from then on this one runs by itself, so that it never jumps.
    if (link && (race.zero === null || performance.now() < race.zero)) race.zero = race.at - link.now + performance.now();
    return performance.now() - race.zero;
  }

  _sendTime() {
    const { race } = this;
    if (race?.time != null && race.entries.find((e) => e.id === this.id)?.time === null) this.link?.send({ t: 'finish', race: race.number, time: race.time });
  }

  /** To be called every frame of a race. */
  onFrame(dt) {
    const { race } = this;
    if (!race?.game) return;
    const { game } = race, { hero, terrain, start } = game, clock = this.clock, audio = this.engine.audio;

    const count = clock === -Infinity ? 99 : Math.max(0, Math.ceil(-clock / 1000));
    if (count !== race.count) {
      if (count <= 3) sounds.count(audio, count === 0);
      $('countdown').textContent = count === 99 ? 'Waiting for the others' : count > 3 ? 'Get ready' : count || 'Go!';
      $('countdown').classList.toggle('small', count > 3);
      if (count === 0) {
        game.controls.held = false;
        this.hint('armed', 'Click to swing your sword at riders beside you. Blue light marks a sniper, orange light a bazooka.', 7);
        setTimeout(() => { if (this.race === race) $('countdown').textContent = ''; }, 900);
      }
      race.count = count;
    }

    race.far = progressAt(terrain, start, hero.entity.position);
    if (race.time === null && clock > 0 && race.far >= race.length) {
      // The line was crossed at some point between the last frame and this one.
      const step = race.far - race.before, part = step > 0 ? Math.min(1, (race.far - race.length) / step) : 0;
      race.time = (clock - part * Math.min(dt * 1000, clock)) / 1000;
      this._sendTime();
      sounds.finish(audio);
      this.announce('Finished', clockText(race.time));
    }
    race.before = race.far;
    race.battle.update();

    race.owed += dt;
    if (clock > 0 && race.owed >= 1 / REPORTS) {
      race.owed = Math.min(race.owed - 1 / REPORTS, 1 / REPORTS);
      this.link?.send({ t: 'at', race: race.number, s: reportOf(game, clock, race.far) }, { skippable: true });
    }
    // The race may have ended with what was just heard.
    if (this.race !== race) return;
    this._threat(race);
    this._hud(race, clock);
  }

  _hud(race, clock) {
    const { game } = race, { camera } = game.eyes, me = game.hero.entity.position;
    this._update('clock', clockText(race.time ?? Math.max(0, clock) / 1000), (t) => { $('raceClock').textContent = t; });
    this._update('left', race.time !== null ? 'Finished' : `${Math.max(0, Math.ceil((race.length - race.far) / 10) * 10)} m to go`, (t) => { $('raceLeft').textContent = t; });
    for (const rival of race.rivals.values()) {
      const p = rival.position, at = camera.worldToScreen({ x: p.x, y: p.y + 1.35, z: p.z }), away = Math.hypot(p.x - me.x, p.z - me.z), { tag } = rival;
      rival.hidden = away < 0.7 && Math.abs(p.y - me.y) < 1.5;
      const seen = at !== null && at.x > -0.1 && at.x < 1.1 && at.y > -0.1 && at.y < 1.1 && away <= LOCK && away > 1.5;
      tag.hidden = !seen;
      if (!seen) continue;
      tag.style.transform = `translate(${(at.x * innerWidth).toFixed(1)}px, ${(at.y * innerHeight).toFixed(1)}px) translate(-50%, -100%)`;
      tag.lastChild.textContent = away > 12 ? ` ${Math.round(away)} m` : '';
    }

    const now = performance.now();
    if (now - (race.listed ?? 0) < 200) return;
    race.listed = now;
    const riders = race.entries.map((e) => ({
      ...e, mine: e.id === this.id, gone: e.out && e.time === null, time: e.id === this.id ? race.time ?? e.time : e.time,
      far: e.id === this.id ? race.far : race.rivals.get(e.id)?.farNow(game.terrain.down) ?? 0,
    })).sort((a, b) => a.gone - b.gone || byPlace(a, b));
    const place = riders.findIndex((r) => r.mine) + 1;
    this._update('place', `${ordinal(place)} of ${riders.length}`, (t) => { $('racePlace').textContent = t; });
    const rows = riders.map((r) => {
      const gap = Math.round(r.far - race.far);
      return [r.color, r.name, r.mine, r.gone ? 'left' : r.time !== null ? clockText(r.time) : r.mine ? '' : `${gap < 0 ? '\u2212' : '+'}${Math.abs(gap)} m`];
    });
    this._update('order', JSON.stringify(rows), () => {
      $('raceOrder').replaceChildren(...rows.map(([color, name, mine, detail]) => row(color, name, detail, mine ? 'me' : '')));
    });
  }

  // ---- The lobby ----

  get _me() { return this.room?.riders.find((r) => r.id === this.id); }

  /** What is going on, or what to do next. */
  _say() {
    const { room, race } = this, broken = this.link?.state === 'broken', others = room.riders.filter((r) => r.id !== this.id);
    const slow = listed(room.riders.filter((r) => r.here && !r.ready).map((r) => (r.id === this.id ? 'you' : r.name)));
    const seconds = Math.max(1, Math.ceil((this._startAt - performance.now()) / 1000)), ready = this._me?.ready;
    this._note(
      broken ? 'The connection broke off. Trying again\u2026'
        : race ? 'Building the mountain\u2026'
          : room.phase !== 'lobby' ? 'A race is under way. You\u2019ll be in the next one.'
            : room.startIn !== null ? (slow ? `Waiting for ${slow}. The race starts anyway in ${seconds} s.` : `Everyone is ready. The race starts in ${seconds}\u2026`)
              : !others.length ? (ready ? 'You\u2019re ready. Waiting for someone to join.' : 'Nobody else is here yet.')
                : ready ? `Waiting for ${slow ?? 'someone'} to get ready.`
                  : `Press Ready when you are. The race starts ${STARTING / 1000} seconds after everyone is.`,
      broken,
    );
  }

  /** Shows how things stand on the race screen. */
  draw() {
    const { room, race } = this, state = this.link?.state ?? 'closed', inside = room !== null && state !== 'closed';
    $('joinForm').hidden = inside;
    $('lobby').hidden = !inside;
    $('join').disabled = state === 'connecting';
    $('leaveRace').textContent = 'Main menu';
    if (!inside) {
      $('raceTitle').textContent = 'Online race';
      this._note(this._problem || (state === 'connecting' ? 'Connecting\u2026' : 'First across the finish line wins. Everyone rides the same mountain, new for every race.'), this._problem !== '');
      return;
    }
    const { riders, phase, results, length, hosting } = room, ready = this._me?.ready, others = riders.length > 1, waiting = phase === 'lobby';
    const place = results ? results.findIndex((r) => r.id === this.id) + 1 : 0;
    $('raceTitle').textContent = !place ? 'Online race' : results[place - 1].time === null ? 'Not finished' : results.length === 1 ? 'Finished' : place === 1 ? 'You won' : `You came ${ordinal(place)}`;
    this._say();
    $('finishers').hidden = !results;
    if (results) $('finishers').replaceChildren(...results.map((r, i) => row(r.color, r.time === null ? r.name : `${i + 1}. ${r.name}`, r.time === null ? 'didn\u2019t finish' : clockText(r.time), r.id === this.id ? 'me' : '')));
    $('riders').replaceChildren(...riders.map((r) => row(r.color, r.name, [r.id === this.id ? `you${this.link.delay ? `, ${Math.ceil(this.link.delay)} ms` : ''}` : '', !r.here ? 'connection lost' : !waiting ? '' : r.ready ? 'ready' : 'not ready'].filter(Boolean).join(', '))));

    $('invite').hidden = !hosting;
    if (hosting) {
      $('inviteNote').textContent = HOSTING[hosting.mode](hosting);
      const links = hosting.mode === 'hosted' ? [`${location.origin}/#race`] : hosting.links;
      this._update('links', links.join(' '), () => $('links').replaceChildren(...links.map(copyable)));
    }
    $('length').value = length;
    $('length').disabled = $('ready').disabled = $('alone').disabled = !waiting || race !== null || state !== 'open';
    $('ready').textContent = ready ? 'Unready' : 'Ready';
    $('ready').classList.toggle('quiet', ready === true);
    $('alone').hidden = others;
  }

  _note(text, problem) {
    if ($('raceNote').textContent !== text) $('raceNote').textContent = text;
    $('raceNote').classList.toggle('problem', problem);
  }
}

function row(color, name, detail, className = '') {
  const dot = el('i');
  dot.style.background = color;
  return el('li', { className }, dot, el('span', {}, name), el('span', {}, detail));
}

function copyable(link) {
  const code = el('code', {}, link), button = el('button', { type: 'button', className: 'quiet' }, 'Copy');
  button.setAttribute('aria-label', `Copy ${link}`);
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link);
      button.textContent = 'Copied';
    } catch {
      getSelection().selectAllChildren(code);
      button.textContent = 'Press Ctrl+C';
    }
    setTimeout(() => { button.textContent = 'Copy'; }, 2000);
  });
  return el('div', {}, code, button);
}
