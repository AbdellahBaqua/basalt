// The race room: who is here, and the race from the start to the results. Every rider's own computer works out their ride;
// the room picks the mountain, says when to go, passes on where everyone is, and keeps the times.
import { randomBytes } from 'node:crypto';
import {
  COLORS, COUNTDOWN, LENGTHS, LOCK, MAX_RIDERS, PAUSE, REPORT_LENGTH, RETURN, SHOTS, STARTING, WEAPONS, byPlace, flightOf, laneOf, pickupsOf, tidyName,
} from '../examples/tallgrass/race/rules.js';

/** Milliseconds. */
const LIMITS = {
  join: 10_000, // From connecting to giving a name.
  others: 30_000, // For the rest to get ready, once two riders are. A forgotten browser tab must not hold up everyone.
  load: 25_000, // For everyone to build the land.
  away: 15_000, // For a lost connection to come back.
  rest: 60_000, // For the others, once the first one is through.
  race: 20 * 60_000,
  answer: 3000, // For a rider to say how an attack ended, once it has landed.
};
/** Meters. Generous, because everyone is a little further on than their last report says. */
const REACH = { take: 45, sword: 12, bazooka: LOCK + 60 };
/** Messages a connection may send per second, and how many it may save up. */
const RATE = { each: 60, most: 180 };

export class Room {
  /** The riders by id, in the order they came. */
  riders = new Map();
  phase = 'lobby';
  length = 'medium';
  race = null;
  /** The last race's riders in the order of their places. */
  results = null;
  /** When the next race begins, or null while riders have to get ready first. */
  startAt = null;
  /**
   * How the server can be reached: `{ mode, links, note }`. Only shown to riders on the server's own computer, unless the
   * mode is 'hosted': then it stands somewhere in the internet, and every rider has the address already.
   */
  hosting = { mode: 'local', links: [], note: '' };

  /** `now` gives milliseconds; `seed` picks the land of the next race. */
  constructor({ now = () => performance.now(), seed = () => randomBytes(4).readUInt32LE() } = {}) {
    Object.assign(this, { now, seed });
    this._waiting = new Set();
    this._count = 0;
    this._races = 0;
    this._shots = 0;
  }

  /** The riders whose connection stands. */
  get here() { return [...this.riders.values()].filter((r) => r.link); }

  /** Takes in a new connection. `link` needs `send(text, options)` and `close(code, reason)`, and gets `onMessage` and `onClose`. */
  connect(link, { local = false } = {}) {
    const guest = { link, local, since: this.now(), rider: null, budget: RATE.most, at: this.now() };
    this._waiting.add(guest);
    link.onMessage = (text) => this._message(guest, text);
    link.onClose = (code) => {
      this._waiting.delete(guest);
      if (guest.rider?.link !== link) return;
      guest.rider.link = null;
      guest.rider.lostAt = this.now();
      // A closed page says so. Anything else is a bad connection, which may come back.
      if (code === 1000 || code === 1001) this._leave(guest.rider);
      this._tellRoom();
    };
  }

  /** To be called a few times a second. */
  tick() {
    if (this.startAt !== null && this.now() >= this.startAt) this._start();
    const now = this.now(), { race } = this;
    for (const g of [...this._waiting]) if (now - g.since > LIMITS.join) g.link.close(4000, 'No name given');
    for (const r of [...this.riders.values()]) {
      if (!r.link && now - r.lostAt > LIMITS.away) { this._leave(r); this._tellRoom(); }
    }
    if (this.phase === 'loading' && now - race.madeAt > LIMITS.load) this._go();
    if (this.phase === 'racing') {
      for (const [n, s] of race.shots) if (now > s.lands + LIMITS.answer) race.shots.delete(n);
      const first = Math.min(...[...race.entries.values()].map((e) => e.time ?? Infinity)) * 1000;
      if (now - race.at > Math.min(LIMITS.race, first + Math.max(LIMITS.rest, first / 2))) this._end();
    }
  }

  setHosting(hosting) {
    this.hosting = { ...this.hosting, ...hosting };
    this._tellRoom();
  }

  _message(guest, text) {
    const now = this.now();
    guest.budget = Math.min(RATE.most, guest.budget + ((now - guest.at) / 1000) * RATE.each);
    guest.at = now;
    if (--guest.budget < 0) { guest.link.close(1008, 'Too many messages'); return; }
    let m;
    try { m = JSON.parse(text); } catch { m = null; }
    if (typeof m !== 'object' || m === null) { guest.link.close(1008, 'Not a message'); return; }
    const { rider } = guest;
    if (m.t === 'ping') guest.link.send(JSON.stringify({ t: 'pong', c: Number(m.c) || 0, s: now }));
    else if (m.t === 'join' && !rider) this._join(guest, m);
    // Someone who came back on a new connection is no longer heard on the old one.
    else if (rider?.link === guest.link) this._from(rider, m);
  }

  _from(rider, m) {
    const { race } = this, entry = race?.entries.get(rider.id), lobby = this.phase === 'lobby';
    if (m.t === 'ready' && lobby) {
      rider.ready = m.on === true;
      this._tellRoom();
    } else if (m.t === 'length' && lobby && Object.hasOwn(LENGTHS, m.value) && m.value !== this.length) {
      this.length = m.value;
      // Nobody has agreed to this one yet.
      for (const r of this.riders.values()) r.ready = false;
      this._tellRoom();
    } else if (m.t === 'start' && lobby && this.riders.size === 1) {
      // Alone there is nobody to wait for.
      rider.ready = true;
      this._start();
    } else if (!entry || entry.out || m.race !== race.number) {
      // Everything below is about the race under way, and this isn't.
    } else if (m.t === 'loaded' && this.phase === 'loading') {
      entry.loaded = true;
      this._goIfReady();
    } else if (m.t === 'at' && this.phase === 'racing' && isReport(m.s)) {
      if (entry.time === null) entry.far = m.s[REPORT_LENGTH - 1];
      entry.at = m.s.slice(1, 4);
      const text = JSON.stringify({ t: 'at', id: rider.id, race: race.number, s: m.s });
      for (const id of race.entries.keys()) if (id !== rider.id) this.riders.get(id)?.link?.send(text, { skippable: true });
    } else if (m.t === 'finish' && this.phase === 'racing' && entry.time === null && Number.isFinite(m.time)) {
      const passed = (this.now() - race.at) / 1000;
      if (passed <= 0) return;
      // The rider's computer measured it. It can't be later than now, and only as much earlier as a bad connection explains.
      entry.time = Math.min(Math.max(m.time, passed - LIMITS.away / 1000 - 1, 0.001), passed);
      entry.item = null;
      this._tellRace();
      this._endIfDone();
    } else if (m.t === 'quit') {
      entry.out = true;
      this._tellRace();
      this._goIfReady();
      this._endIfDone();
    } else if (m.t === 'take' && isRiding(entry)) {
      this._take(entry, m);
    } else if (m.t === 'fire' && isRiding(entry)) {
      this._fire(entry, m);
    } else if (m.t === 'felt') {
      this._felt(entry, m);
    }
  }

  _join(guest, { name, key }) {
    const { link, local } = guest;
    let rider = typeof key === 'string' ? [...this.riders.values()].find((r) => r.key === key) : null;
    if (rider) {
      const old = rider.link;
      rider.link = link;
      old?.close(4001, 'Connected again');
    } else {
      if (this.riders.size >= MAX_RIDERS) {
        link.send(JSON.stringify({ t: 'no', why: `The race is full. There is room for ${MAX_RIDERS}.` }));
        link.close(4002, 'Full');
        return;
      }
      const riders = [...this.riders.values()], taken = (what, value) => riders.some((r) => r[what] === value), plain = tidyName(name);
      let free = plain;
      for (let n = 2; taken('name', free); n++) free = `${[...plain].slice(0, 14).join('')} ${n}`;
      rider = { id: ++this._count, key: randomBytes(12).toString('hex'), name: free, color: COLORS.find((c) => !taken('color', c)), link, local, ready: false, lostAt: 0 };
      this.riders.set(rider.id, rider);
    }
    guest.rider = rider;
    this._waiting.delete(guest);
    link.send(JSON.stringify({ t: 'welcome', id: rider.id, key: rider.key }));
    this._tellRoom();
    if (this.race?.entries.has(rider.id)) link.send(this._raceText());
  }

  _leave(rider) {
    this.riders.delete(rider.id);
    const entry = this.race?.entries.get(rider.id);
    if (entry && !entry.out) {
      entry.out = true;
      this._tellRace();
      this._goIfReady();
      this._endIfDone();
    }
    if (!this.riders.size) this.results = null;
  }

  // ---- The race ----

  /** Decides when to begin: soon if everyone is ready, later if two or more are, and not at all otherwise. */
  _weigh() {
    const { here } = this, ready = here.filter((r) => r.ready).length;
    const state = this.phase === 'lobby' && ready > 1 ? here.map((r) => `${r.id} ${r.ready}`).join() : '';
    // The clock starts again only when someone came, went, or changed their mind.
    if (state === this._state) return;
    this._state = state;
    this.startAt = state ? this.now() + (ready === here.length ? STARTING : LIMITS.others) : null;
  }

  _start() {
    const here = this.here.filter((r) => r.ready);
    for (const r of this.riders.values()) r.ready = false;
    this.phase = 'loading';
    this.results = null;
    const seed = this.seed(), length = LENGTHS[this.length];
    this.race = {
      number: ++this._races, seed, length, madeAt: this.now(), at: null,
      entries: new Map(here.map(({ id, name, color }, i) => [id, {
        id, name, color, lane: laneOf(i, here.length), loaded: false, time: null, far: 0, out: false,
        // The weapon that was picked up, `{ kind, shots }`, the last reported place, and when the next shot may come.
        item: null, at: null, next: 0,
      }])),
      pickups: pickupsOf({ seed, length }),
      /** When a weapon that was taken lies there again, by its id. */
      gone: new Map(),
      /** Attacks on their way, by number: `{ by, at, kind, lands }`. */
      shots: new Map(),
    };
    this._tellRoom();
    this._tellRace();
  }

  _goIfReady() {
    if (this.phase === 'loading' && [...this.race.entries.values()].every((e) => e.loaded || e.out)) this._go();
  }

  _go() {
    this.phase = 'racing';
    this.race.at = this.now() + COUNTDOWN;
    this._tellRoom();
    this._tellRace();
    this._endIfDone();
  }

  _endIfDone() {
    if (this.phase === 'racing' && [...this.race.entries.values()].every((e) => e.time !== null || e.out)) this._end();
  }

  _end() {
    this.results = [...this.race.entries.values()].sort(byPlace).map(({ id, name, color, time, far }) => ({ id, name, color, time, far }));
    this.phase = 'lobby';
    this.race = null;
    this._tellRoom();
  }

  // ---- Weapons. The attacker's computer says who was in the way, the other one's whether the sword was up in time. ----

  /** Gives a weapon on the course to whoever asks first. It replaces the one they had. */
  _take(entry, { id }) {
    const { race } = this, now = this.now(), pickup = race.pickups[id];
    if (!pickup || this.phase !== 'racing' || now < race.at || race.gone.get(id) > now || Math.abs(entry.far - pickup.far) > REACH.take) return;
    race.gone.set(id, now + RETURN);
    entry.item = { kind: pickup.kind, shots: SHOTS[pickup.kind] };
    this._tellRace();
  }

  _fire(entry, { kind, at, to }) {
    const { race } = this, now = this.now(), other = race.entries.get(at), target = other !== entry && isRiding(other) ? other : null;
    if (this.phase !== 'racing' || now < race.at || !WEAPONS.includes(kind)) return;
    // Only a sniper can miss.
    if (!target && kind !== 'sniper') return;
    const meters = target && entry.at && target.at ? Math.hypot(...entry.at.map((v, i) => v - target.at[i])) : 0;
    if (kind === 'sword') {
      if (meters > REACH.sword) return;
    } else {
      if (entry.item?.kind !== kind || now < entry.next || (kind === 'bazooka' && meters > REACH.bazooka)) return;
      // A little less than a rider has to wait, for messages that catch up with each other.
      entry.next = now + PAUSE * 0.8;
      if (--entry.item.shots === 0) entry.item = null;
      this._tellRace();
    }
    const n = ++this._shots, shot = { by: entry.id, at: target?.id ?? null, kind, lands: now + flightOf(kind, meters) };
    if (target) race.shots.set(n, shot);
    this._tellRiders({ t: 'shot', race: race.number, n, ...shot, to: isPlace(to) ? to : null });
  }

  /** How an attack ended for the one it was meant for. */
  _felt(entry, { n, how }) {
    const { race } = this, shot = race.shots.get(n);
    if (shot?.at !== entry.id) return;
    race.shots.delete(n);
    this._tellRiders({ t: 'hit', race: race.number, n, by: shot.by, at: shot.at, kind: shot.kind, how: how === 'hit' || how === 'parried' ? how : 'missed' });
  }

  // ---- Messages to the riders. All but `shot` and `hit` say how things are, not what changed, so one that got lost does no harm. ----

  _tellRoom() {
    this._weigh();
    const { phase, length, results, hosting, startAt } = this, startIn = startAt === null ? null : Math.max(0, Math.round(startAt - this.now()));
    const riders = [...this.riders.values()].map(({ id, name, color, link, ready }) => ({ id, name, color, here: link !== null, ready }));
    const room = { t: 'room', phase, length, results, startIn, riders }, all = JSON.stringify(room), local = JSON.stringify({ ...room, hosting });
    for (const r of this.riders.values()) r.link?.send(r.local || hosting.mode === 'hosted' ? local : all);
  }

  _raceText() {
    const { number, seed, length, at, entries, gone } = this.race, now = this.now();
    return JSON.stringify({
      t: 'race', number, seed, length, at, gone: Object.fromEntries([...gone].filter(([, back]) => back > now)),
      entries: [...entries.values()].map(({ id, name, color, lane, time, far, out, item }) => ({ id, name, color, lane, time, far, out, item })),
    });
  }

  _tellRace() { if (this.race) this._sendRiders(this._raceText()); }

  _tellRiders(message) { this._sendRiders(JSON.stringify(message)); }

  _sendRiders(text) { for (const id of this.race.entries.keys()) this.riders.get(id)?.link?.send(text); }
}

const isRiding = (entry) => entry !== undefined && entry.time === null && !entry.out;
const isPlace = (p) => Array.isArray(p) && p.length === 3 && p.every((n) => Number.isFinite(n) && Math.abs(n) < 1e7);

const isReport = (s) => Array.isArray(s) && s.length === REPORT_LENGTH && s.every((n) => Number.isFinite(n) && Math.abs(n) < 1e7);
