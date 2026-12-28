// A second player for trying out races without a second person. It connects like a browser and rides with the game's own
// physics, only without a screen.
// Usage, while the server runs: node tests/friend.mjs [address] [name] [races]
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { request as secureRequest } from 'node:https';
import { fileURLToPath } from 'node:url';
import { buildGame } from '../examples/tallgrass/game.js';
import { Link } from '../examples/tallgrass/race/link.js';
import { reportOf } from '../examples/tallgrass/race/rivals.js';
import { REPORTS, progressAt } from '../examples/tallgrass/race/rules.js';

/** As much of the browser's WebSocket as the game uses. Node.js only has its own from version 22 on. */
export class Socket {
  readyState = 0;
  onopen = null;
  onmessage = null;
  onclose = null;

  constructor(url) {
    const { protocol, host, hostname, port, pathname } = new URL(url), secure = protocol === 'wss:';
    const headers = { Host: host, Origin: `${secure ? 'https' : 'http'}://${host}`, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') };
    let rest = Buffer.alloc(0), code = 1006;
    const over = () => { if (this.readyState !== 3) { this.readyState = 3; this.onclose?.({ code }); } };
    const call = (secure ? secureRequest : request)({ hostname, port, path: pathname, headers });
    call.on('error', over);
    call.on('response', (r) => { r.resume(); over(); });
    call.on('upgrade', (_, socket, head) => {
      this._socket = socket;
      this.readyState = 1;
      const read = (data) => {
        rest = Buffer.concat([rest, data]);
        while (rest.length >= 2) {
          const short = rest[1] & 127, at = short === 126 ? 4 : 2;
          if (rest.length < at) return;
          const n = short === 126 ? rest.readUInt16BE(2) : short, opcode = rest[0] & 15;
          if (rest.length < at + n) return;
          const body = rest.subarray(at, at + n);
          rest = rest.subarray(at + n);
          if (opcode === 1) this.onmessage?.({ data: body.toString() });
          if (opcode === 9) this._write(10, body);
          if (opcode === 8) { code = body.readUInt16BE(0); socket.end(); }
        }
      };
      socket.on('data', read);
      socket.on('error', over);
      socket.on('close', over);
      this.onopen?.();
      if (head.length) read(head);
    });
    call.end();
  }

  _write(opcode, body) {
    const mask = randomBytes(4), n = body.length;
    const head = n < 126 ? Buffer.from([128 | opcode, 128 | n]) : Buffer.from([128 | opcode, 254, n >> 8, n & 255]);
    this._socket.write(Buffer.concat([head, mask, Buffer.from(body).map((v, i) => v ^ mask[i & 3])]));
  }

  send(text) { this._write(1, Buffer.from(text)); }
  close(code = 1000) { if (this.readyState === 1) this._write(8, Buffer.from([code >> 8, code & 255])); }
  /** Breaks the connection off without a word, as a bad network does. */
  cut() { this._socket.destroy(); }
}

/** Rides every race straight down, in gentle turns, with a trick now and then. The caller moves time on with `step`. */
export class Friend {
  room = null;
  race = null;
  /** What was heard about the other riders: the last report of each. */
  others = new Map();

  /** With `willing`, it is always ready for the next race. */
  constructor({ url, name, now, willing = false }) {
    this.willing = willing;
    this.link = new Link({ url, name, now, Socket });
    this.link.onMessage = (m) => this._hear(m);
    this.link.open();
  }

  _hear(m) {
    if (m.t === 'welcome') this.id = m.id;
    if (m.t === 'room') {
      this.room = m;
      if (this.willing && m.phase === 'lobby' && !m.riders.find((r) => r.id === this.id)?.ready) this.ready();
    }
    if (m.t === 'at') this.others.set(m.id, m.s);
    if (m.t !== 'race') return;
    if (this.race?.number === m.number) { Object.assign(this.race, { at: m.at, entries: m.entries }); return; }
    const { lane } = m.entries.find((e) => e.id === this.id);
    this.race = { ...m, game: buildGame({ seed: m.seed, lane, view: false }), time: null, owed: 0, t: 0 };
    this.link.send({ t: 'loaded', race: m.number });
  }

  ready(on = true) { this.link.send({ t: 'ready', on }); }

  /** Rides on for `dt` seconds. */
  step(dt) {
    const { race, link } = this;
    if (!race || race.at === null) return;
    const clock = link.now - race.at, { hero, tricks, scene, terrain, start } = race.game;
    if (clock > 0) {
      race.t += dt;
      hero.glide = true;
      hero.stick.y = 1;
      hero.yaw = terrain.facing + 0.35 * Math.sin(race.t * 0.6 + this.id);
      // Against a rock or a tree: around it.
      hero.stick.x = race.t > 2 && hero.speedOverGround < 1.5 ? 1 : 0;
      if (hero.stick.x) hero.yaw += 1.2;
      if (Math.floor(race.t / 5) !== Math.floor((race.t - dt) / 5)) tricks.do('treflip');
    }
    scene.advance(dt);
    race.far = progressAt(terrain, start, hero.entity.position);
    if (race.time === null && race.far >= race.length) {
      race.time = clock / 1000;
      link.send({ t: 'finish', race: race.number, time: race.time });
    }
    race.owed += dt;
    if (clock > 0 && race.owed >= 1 / REPORTS) {
      race.owed -= 1 / REPORTS;
      link.send({ t: 'at', race: race.number, s: reportOf(race.game, clock, race.far) });
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [address = 'http://localhost:5173', name = 'Friend', races = '1'] = process.argv.slice(2);
  const friend = new Friend({ url: `${address.replace(/^http/, 'ws')}/race`, name, willing: true });
  let last = performance.now(), number = 0, done = 0;
  friend.link.onState = (state, why) => { console.log(state, why); if (state === 'closed') process.exit(0); };
  setInterval(() => {
    const now = performance.now();
    friend.step(Math.min((now - last) / 1000, 0.1));
    last = now;
    if (friend.race && friend.race.number !== number) { number = friend.race.number; console.log(`race ${number}, land ${friend.race.seed}, ${friend.race.length} m`); }
    if (friend.race && friend.room?.phase === 'lobby') {
      console.log(friend.room.results.map((r) => `${r.name} ${r.time?.toFixed(2) ?? `${Math.round(r.far)} m`}`).join(', '));
      friend.race = null;
      if (++done >= Number(races)) friend.link.close();
    }
  }, 1000 / 60);
}
