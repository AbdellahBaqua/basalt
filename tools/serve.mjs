// Static file server for development. Browsers won't load ES modules from file:// pages.
// Usage: node tools/serve.mjs [port]
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const port = Number(process.argv[2] ?? process.env.PORT ?? 5173);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.bin': 'application/octet-stream',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav',
};

/** The agents trained so far, newest first, for training/index.html. */
async function trainingRuns() {
  const folder = join(root, 'training', 'runs'), list = (path) => readdir(path).catch(() => []);
  const runs = await Promise.all((await list(folder)).map(async (name) => {
    const files = await list(join(folder, name)), replays = (await list(join(folder, name, 'replays'))).filter((f) => f.endsWith('.json')).sort();
    return { name, replays, policy: files.includes('policy.json'), changed: (await stat(join(folder, name))).mtimeMs };
  }));
  return runs.filter((r) => r.replays.length).sort((a, b) => b.changed - a.changed);
}

const server = createServer(async (req, res) => {
  const fail = (code, text) => res.writeHead(code, { 'Content-Type': 'text/plain' }).end(text);
  try {
    if (new URL(req.url, 'http://localhost').pathname === '/training/runs.json') {
      const text = JSON.stringify(await trainingRuns());
      return res.writeHead(200, { 'Content-Type': types['.json'], 'Cache-Control': 'no-store' }).end(text);
    }
    let path = join(root, decodeURIComponent(new URL(req.url, 'http://localhost').pathname));
    if (path !== root && !path.startsWith(root + sep)) return fail(403, 'Forbidden');
    let info = await stat(path);
    if (info.isDirectory()) {
      path = join(path, 'index.html');
      info = await stat(path);
    }
    // No caching, so a reload always shows the latest edit.
    res.writeHead(200, { 'Content-Type': types[extname(path).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': 'no-store' });
    if (req.method === 'HEAD') res.end();
    else createReadStream(path).pipe(res);
  } catch (error) {
    if (error instanceof URIError) fail(400, 'Bad request');
    else fail(404, `Not found: ${req.url}`);
  }
});

server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE' ? `Port ${port} is in use. Try: node tools/serve.mjs ${port + 1}` : error.message);
  process.exit(1);
});
// Only reachable from this computer.
server.listen(port, '127.0.0.1', () => console.log(`Open http://localhost:${port}`));
