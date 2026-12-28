// The connection to the race room: it comes back by itself after a break, and knows what time it is on the server.

/** Waits before each new try, in milliseconds. Together they are a little less than the server keeps a place free. */
const TRIES = [300, 700, 1500, 2500, 3500, 4000];
/** Bytes that may wait to be sent before `skippable` messages are left out. */
const WAITING = 1024;

export class Link {
  /** Called with every message but the ones about the time. */
  onMessage = null;
  /** Called with 'connecting', 'open', 'broken' (it will try again) or 'closed' (it won't), and the reason if the server gave one. */
  onState = null;
  state = 'closed';

  constructor({ url, name, Socket = WebSocket, now = () => performance.now() }) {
    Object.assign(this, { url, name, Socket, clock: now });
    this._key = null;
    this._try = 0;
    this._samples = [];
  }

  open() {
    this._set(this._key ? 'broken' : 'connecting');
    const socket = (this._socket = new this.Socket(this.url));
    socket.onopen = () => socket.send(JSON.stringify({ t: 'join', name: this.name, key: this._key ?? undefined }));
    socket.onmessage = ({ data }) => { if (socket === this._socket) this._hear(JSON.parse(data)); };
    socket.onclose = ({ code }) => { if (socket === this._socket) this._lost(code); };
    return this;
  }

  /** `skippable` messages are left out while the connection can't keep up: a late one is worth less than the next. */
  send(message, { skippable = false } = {}) {
    if (this._socket?.readyState !== 1 || (skippable && this._socket.bufferedAmount > WAITING)) return;
    this._socket.send(JSON.stringify(message));
  }

  close() {
    const socket = this._socket;
    this._socket = null;
    this._rest();
    socket?.close(1000);
    this._set('closed');
  }

  /** The server's time in milliseconds, as well as it can be told from here. */
  get now() { return this.clock() + this._offset; }
  /** Milliseconds to the server and back. */
  get delay() { return this._best?.trip ?? 0; }
  get _offset() { return this._best?.offset ?? 0; }

  _set(state, why = '') {
    this.state = state;
    this.onState?.(state, why);
  }

  _rest() {
    clearTimeout(this._retry);
    clearTimeout(this._pinging);
  }

  _hear(m) {
    if (m.t === 'pong') {
      // The quicker the answer, the less there is to guess about when the server gave it.
      const now = this.clock(), trip = now - m.c;
      this._samples.push({ trip, offset: m.s + trip / 2 - now });
      if (this._samples.length > 12) this._samples.shift();
      this._best = this._samples.reduce((a, b) => (b.trip < a.trip ? b : a));
      return;
    }
    if (m.t === 'welcome') {
      this._key = m.key;
      this._try = 0;
      this._samples = [];
      this._asked = 0;
      this._ping();
    }
    if (m.t === 'no') this._why = m.why;
    this.onMessage?.(m);
    if (m.t === 'welcome') this._set('open');
  }

  _ping() {
    this.send({ t: 'ping', c: this.clock() });
    this._pinging = setTimeout(() => this._ping(), ++this._asked < 6 ? 120 : 2000);
  }

  _lost(code) {
    this._rest();
    // 4000 and up is the server's own decision, 1001 the end of the server. Neither changes by trying again.
    if (this._key && code < 4000 && code !== 1001 && this._try < TRIES.length) {
      this._set('broken');
      this._retry = setTimeout(() => this.open(), TRIES[this._try++]);
      return;
    }
    const why = this._why || (code === 4001 ? 'You connected again from somewhere else.' : this._key ? 'The connection to the race is gone. The host may have stopped it.' : '');
    this._socket = null;
    this._set('closed', why);
  }
}
