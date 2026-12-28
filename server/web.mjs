// The web server: the pages of the games, and the race room at /race.
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGzip } from 'node:zlib';
import { Pages } from './bundle.mjs';
import { Room } from './room.mjs';
import { accept } from './websocket.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
/** What visitors may have. Everything else in the project folder stays private, the history in .git above all. */
const PUBLIC = new Set(['index.html', 'src', 'examples', 'training']);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
};
const TEXT = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.gltf']);

/** The agents trained so far, newest first, for training/index.html. */
async function trainingRuns() {
  const folder = join(root, 'training', 'runs'), list = (path) => readdir(path).catch(() => []);
  const runs = await Promise.all((await list(folder)).map(async (name) => {
    const files = await list(join(folder, name)), replays = (await list(join(folder, name, 'replays'))).filter((f) => f.endsWith('.json')).sort();
    return { name, replays, policy: files.includes('policy.json'), changed: (await stat(join(folder, name))).mtimeMs };
  }));
  return runs.filter((r) => r.replays.length).sort((a, b) => b.changed - a.changed);
}

/** The file for a request path, or null if there is nothing to see there. */
export function publicFile(pathname) {
  const path = join(root, decodeURIComponent(pathname)), inside = relative(root, path);
  if (inside === '') return join(root, 'index.html');
  const parts = inside.split(sep);
  // Windows has several names for one file: "a.", "a " and "a::$DATA" are all "a".
  if (!PUBLIC.has(parts[0]) || parts.some((p) => p.startsWith('.') || /[:\0]|[. ]$/.test(p))) return null;
  return path;
}

const pages = new Pages(publicFile);

/** Sends a page with everything it needs in it. A browser that already has it only asks whether it is still the latest. */
async function sendPage(req, res, page) {
  const { tag, plain, br, gzip } = await pages.get(page), takes = req.headers['accept-encoding'] ?? '';
  const [body, encoding] = /\bbr\b/.test(takes) ? [br, 'br'] : /\bgzip\b/.test(takes) ? [gzip, 'gzip'] : [plain, ''];
  const head = { 'Content-Type': types['.html'], 'Cache-Control': 'no-cache', ETag: tag, Vary: 'Accept-Encoding', 'X-Content-Type-Options': 'nosniff' };
  if (req.headers['if-none-match']?.includes(tag)) { res.writeHead(304, head).end(); return; }
  if (encoding) head['Content-Encoding'] = encoding;
  res.writeHead(200, { ...head, 'Content-Length': body.length }).end(req.method === 'HEAD' ? undefined : body);
}

async function answer(req, res) {
  // Only the path counts, so that no address can name another server.
  const pathname = req.url.split(/[?#]/)[0];
  // No caching, so a reload always shows the latest edit.
  const send = (code, type, more = {}) => res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...more });
  const fail = (code, text, more) => send(code, 'text/plain; charset=utf-8', more).end(text);
  if (req.method !== 'GET' && req.method !== 'HEAD') return fail(405, 'Only GET and HEAD', { Allow: 'GET, HEAD' });
  try {
    if (pathname === '/training/runs.json') return send(200, types['.json']).end(JSON.stringify(await trainingRuns()));
    let path = publicFile(pathname);
    if (!path) return fail(404, 'Not found');
    let info = await stat(path);
    if (info.isDirectory()) {
      // Without the slash, the page's own links would point to the wrong place.
      if (!pathname.endsWith('/')) return fail(301, 'Moved', { Location: `${encodeURI(relative(root, path).split(sep).pop())}/` });
      path = join(path, 'index.html');
      info = await stat(path);
    }
    const end = extname(path).toLowerCase();
    if (end === '.html') {
      // A page that can't be put into one file, because one of its modules is missing for example, is sent as it is.
      try { return await sendPage(req, res, `/${relative(root, path).split(sep).join('/')}`); } catch (error) { if (res.headersSent) throw error; }
    }
    const packed = TEXT.has(end) && info.size > 1024 && /\bgzip\b/.test(req.headers['accept-encoding'] ?? '');
    send(200, types[end] ?? 'application/octet-stream', packed ? { 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' } : { 'Content-Length': info.size });
    if (req.method === 'HEAD') { res.end(); return; }
    const file = createReadStream(path).on('error', () => res.destroy());
    res.on('close', () => file.destroy());
    if (packed) file.pipe(createGzip()).pipe(res);
    else file.pipe(res);
  } catch (error) {
    if (res.headersSent) res.destroy();
    else if (error instanceof URIError) fail(400, 'Bad request');
    else fail(404, 'Not found');
  }
}

/** Whether a request comes from this very computer, and not from a visitor through the tunnel, which ends here as well. */
export function isLocal({ socket, headers }) {
  const home = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket.remoteAddress), name = (headers.host ?? '').replace(/:\d+$/, '');
  return home && ['localhost', '127.0.0.1', '[::1]'].includes(name) && !headers['x-forwarded-for'] && !headers['x-forwarded-host'] && !headers.forwarded;
}

/** The server, ready for `listen`, with its race room as `server.room`. */
export function createWebServer({ room = new Room() } = {}) {
  const server = createServer(answer), links = new Set();
  server.room = room;
  server.maxConnections = 256;
  // Longer than the servers in front of it keep a connection, or they would now and then use one that is just closing.
  server.keepAliveTimeout = 120_000;
  server.headersTimeout = 125_000;
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const wrong = req.url.split('?')[0] !== '/race' || links.size >= 32;
    const link = wrong ? (socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'), null) : accept(req, socket, head);
    if (!link) return;
    links.add(link);
    room.connect(link, { local: isLocal(req) });
    const { onClose } = link;
    link.onClose = (code) => { links.delete(link); onClose(code); };
  });
  const timers = [setInterval(() => room.tick(), 250), setInterval(() => { for (const l of links) l.beat(); }, 10_000)];
  server.on('close', () => timers.forEach(clearInterval));
  // Made ahead of time, so that not even the first visitor waits for it.
  server.on('listening', () => { pages.get('/index.html').catch(() => {}); });
  /** Ends everything at once, also the connections that are still open. */
  server.shut = () => {
    for (const l of [...links]) l.close(1001, 'Server stopped');
    return new Promise((done) => { server.close(done); server.closeAllConnections(); });
  };
  return server;
}

/** This computer's addresses in its own network, real network cards before the made-up ones of other programs. */
export function homeAddresses(all = networkInterfaces()) {
  const made = /vethernet|wsl|virtual|vmware|vbox|docker|hyper-v|tap|tun|vpn|tailscale|zerotier|bluetooth/i;
  const found = Object.entries(all).flatMap(([name, list]) => list.filter((a) => a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')).map((a) => ({ address: a.address, made: made.test(name) })));
  const real = found.filter((a) => !a.made);
  return (real.length ? real : found).map((a) => a.address);
}
