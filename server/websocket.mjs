// The server's side of WebSocket (RFC 6455), as much of it as a game needs: short text messages.
import { createHash } from 'node:crypto';

const OPCODE = { more: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 };
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** Whether a page may connect: only pages that came from this server itself, so that other web sites can't join in. */
function sameSite({ headers }) {
  try {
    const from = new URL(headers.origin).host;
    return from === headers.host || from === headers['x-forwarded-host'];
  } catch { return false; }
}

/** Answers an `upgrade` request. Returns the connection, or null after turning the request down. */
export function accept(request, socket, head, options) {
  const { headers } = request, key = headers['sec-websocket-key'] ?? '';
  const refuse = (status) => { socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); return null; };
  if (request.method !== 'GET' || headers.upgrade?.toLowerCase() !== 'websocket' || headers['sec-websocket-version'] !== '13') return refuse('400 Bad Request');
  if (Buffer.from(key, 'base64').length !== 16) return refuse('400 Bad Request');
  if (!sameSite(request)) return refuse('403 Forbidden');
  const answer = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${answer}\r\n\r\n`);
  return new Connection(socket, head, options);
}

export class Connection {
  /** Called with the text of every message. */
  onMessage = null;
  /** Called once, with 1006 if the connection broke off without a goodbye. */
  onClose = null;
  closed = false;

  constructor(socket, head, { longest = 4096 } = {}) {
    Object.assign(this, { socket, longest });
    this._rest = head?.length ? Buffer.from(head) : Buffer.alloc(0);
    this._parts = [];
    this._size = 0;
    this._answered = true;
    socket.setNoDelay(true);
    socket.setTimeout(0);
    socket.on('data', (data) => this._read(data));
    socket.on('error', () => this._gone(1006));
    socket.on('close', () => this._gone(1006));
    // What came along with the request waits until there is someone to hear it.
    if (this._rest.length) queueMicrotask(() => this._read(Buffer.alloc(0)));
  }

  /** `skippable` messages are left out while the other side is too slow to keep up. */
  send(text, { skippable = false } = {}) {
    if (this.closed || (skippable && this.socket.writableLength > 4096)) return;
    if (this.socket.writableLength > 1 << 20) { this.drop(); return; }
    this._write(OPCODE.text, Buffer.from(text));
  }

  /** Says goodbye and hangs up. */
  close(code = 1000, reason = '') {
    if (this.closed) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason));
    body.writeUInt16BE(code);
    body.write(reason, 2);
    this._write(OPCODE.close, body);
    this.socket.end();
    // Whoever doesn't hang up as well is cut off.
    setTimeout(() => this.socket.destroy(), 2000).unref();
    this._gone(code);
  }

  /** Cuts the connection. */
  drop() {
    this.socket.destroy();
    this._gone(1006);
  }

  /** To be called every few seconds: finds out when the other side has silently disappeared. */
  beat() {
    if (this.closed) return;
    if (!this._answered) { this.drop(); return; }
    this._answered = false;
    this._write(OPCODE.ping, Buffer.alloc(0));
  }

  _gone(code) {
    if (this.closed) return;
    this.closed = true;
    this._rest = Buffer.alloc(0);
    this._parts = [];
    this.onClose?.(code);
  }

  _write(opcode, body) {
    const n = body.length, head = Buffer.alloc(n < 126 ? 2 : n < 65536 ? 4 : 10);
    head[0] = 0x80 | opcode;
    if (n < 126) head[1] = n;
    else if (n < 65536) { head[1] = 126; head.writeUInt16BE(n, 2); }
    else { head[1] = 127; head.writeBigUInt64BE(BigInt(n), 2); }
    this.socket.write(Buffer.concat([head, body]));
  }

  _read(data) {
    if (this.closed) return;
    this._answered = true;
    this._rest = this._rest.length ? Buffer.concat([this._rest, data]) : data;
    while (!this.closed && this._frame());
  }

  /** Takes one frame off the front of what has arrived. Returns false if there isn't a whole one yet. */
  _frame() {
    const b = this._rest;
    if (b.length < 2) return false;
    const last = (b[0] & 0x80) !== 0, opcode = b[0] & 15, control = opcode >= 8;
    let n = b[1] & 127, at = 2;
    if (b[0] & 0x70 || !(b[1] & 0x80) || (control && (!last || n > 125))) { this.close(1002); return false; }
    if (n === 126) {
      if (b.length < 4) return false;
      n = b.readUInt16BE(2);
      at = 4;
    } else if (n === 127) {
      if (b.length < 10) return false;
      n = Number(b.readBigUInt64BE(2));
      at = 10;
    }
    if (!control && this._size + n > this.longest) { this.close(1009); return false; }
    if (b.length < at + 4 + n) return false;
    const mask = b.subarray(at, at + 4), body = Buffer.from(b.subarray(at + 4, at + 4 + n));
    for (let i = 0; i < n; i++) body[i] ^= mask[i & 3];
    this._rest = b.subarray(at + 4 + n);

    if (opcode === OPCODE.ping) this._write(OPCODE.pong, body);
    else if (opcode === OPCODE.close) this._goodbye(body);
    else if (opcode === OPCODE.text || opcode === OPCODE.more) this._text(opcode, last, body);
    else if (opcode !== OPCODE.pong) this.close(opcode === OPCODE.binary ? 1003 : 1002);
    return true;
  }

  _text(opcode, last, body) {
    // A message in several parts starts with a text frame, and only the parts after it are "more".
    if ((opcode === OPCODE.more) !== this._parts.length > 0) { this.close(1002); return; }
    this._parts.push(body);
    this._size += body.length;
    // Empty parts don't add to the size, but they do add up.
    if (!last) { if (this._parts.length > 64) this.close(1009); return; }
    const whole = Buffer.concat(this._parts);
    this._parts = [];
    this._size = 0;
    let text;
    try { text = utf8.decode(whole); } catch { this.close(1007); return; }
    this.onMessage?.(text);
  }

  _goodbye(body) {
    const code = body.length >= 2 ? body.readUInt16BE(0) : 1000;
    this._write(OPCODE.close, body.subarray(0, 2));
    this.socket.end();
    this._gone(code);
  }
}
