import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { bundle, Pages } from '../server/bundle.mjs';
import { createWebServer, publicFile } from '../server/web.mjs';

const read = (path) => readFile(publicFile(path), 'utf8');
/** The modules inside a finished page, by name. */
const modulesOf = (html) => JSON.parse(html.match(/const files = (\{.*\});$/m)[1]);

test('a page carries its styles and every module it needs', async () => {
  for (const [page, entry] of [['/index.html', '/examples/tallgrass/main.js'], ['/training/index.html', '/training/watch.js']]) {
    const html = await bundle(page, read), modules = modulesOf(html);
    assert.doesNotMatch(html, /<link rel="stylesheet"|<script[^>]* src=/, `${page} still loads something`);
    assert.ok(modules[`~${entry}`], `${page} lacks its own module`);
    assert.ok(Object.keys(modules).length > 30, `only ${Object.keys(modules).length} modules`);
    for (const [name, code] of Object.entries(modules)) {
      assert.doesNotMatch(code, /^\s*(import|export)\b[^;]*?from\s*'\./m, `${name} still imports a separate file`);
      for (const [, to] of code.matchAll(/(?:\bfrom\s*|^\s*import\s*)'([^']+)'/gm)) assert.ok(to in modules, `${name} needs ${to}`);
      // Apart from the names of the imports, nothing in a module changes.
      const restored = code.replace(/\n\/\/# sourceURL=.*\n$/, ''), original = await read(name.slice(1)), strip = (s) => s.replace(/'(~|\.{1,2})\/[^']*'/g, '');
      assert.equal(strip(restored), strip(original), name);
    }
  }
});

test('code that contains HTML can\u2019t break out of the page', async () => {
  const files = {
    '/p/index.html': '<body><script type="module" src="a.js"></script></body>',
    '/p/a.js': 'import { b } from \'../b.js\';\nexport const a = "</script><script>alert(1)</script><!--$&" + b;',
    '/b.js': 'import \'./p/a.js\';\nexport const b = 1;',
  };
  const html = await bundle('/p/index.html', async (path) => files[path]);
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.deepEqual(Object.keys(modulesOf(html)), ['~/p/a.js', '~/b.js'], 'two modules that import each other');
  assert.ok(modulesOf(html)['~/p/a.js'].includes('"</script><script>alert(1)</script><!--$&" + b;'));
});

test('a page is made once, and again after an edit', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'pages-'));
  try {
    const write = async (name, text, seconds) => { await writeFile(join(folder, name), text); await utimes(join(folder, name), seconds, seconds); };
    await write('index.html', '<body><script type="module" src="a.js"></script></body>', 1000);
    await write('a.js', 'import \'./b.js\';', 1000);
    await write('b.js', 'let version = 1;', 1000);
    const pages = new Pages((path) => (path.includes('secret') ? null : join(folder, path)));
    const [first, second] = await Promise.all([pages.get('/index.html'), pages.get('/index.html')]);
    assert.equal(first, second, 'two visitors at once');
    assert.equal(await pages.get('/index.html'), first);
    await write('b.js', 'let version = 2;', 2000);
    const edited = await pages.get('/index.html');
    assert.notEqual(edited.tag, first.tag);
    assert.ok(edited.plain.includes('let version = 2;'));
    await write('b.js', 'import \'./secret.js\';', 3000);
    await assert.rejects(pages.get('/index.html'), /not public/);
    await write('b.js', 'let version = 3;', 4000);
    assert.ok((await pages.get('/index.html')).plain.includes('let version = 3;'), 'works again once the mistake is gone');
  } finally {
    await rm(folder, { recursive: true });
  }
});

test('the server sends a page packed, and only once', async () => {
  const server = createWebServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const get = (path, headers = {}, method = 'GET') => new Promise((done, fail) => {
    request({ port: server.address().port, path, headers, method }, (res) => {
      const parts = [];
      res.on('data', (d) => parts.push(d)).on('end', () => done({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
    }).on('error', fail).end();
  });
  try {
    const plain = await get('/'), br = await get('/', { 'Accept-Encoding': 'gzip, deflate, br' }), gzip = await get('/', { 'Accept-Encoding': 'gzip' });
    assert.equal(plain.headers['content-encoding'], undefined);
    assert.equal(br.headers['content-encoding'], 'br');
    assert.ok(brotliDecompressSync(br.body).equals(plain.body));
    assert.ok(gunzipSync(gzip.body).equals(plain.body));
    assert.ok(br.body.length < 160_000, `${br.body.length} bytes to send`);
    const again = await get('/', { 'If-None-Match': br.headers.etag });
    assert.deepEqual([again.status, again.body.length], [304, 0]);
    const head = await get('/', {}, 'HEAD');
    assert.deepEqual([head.status, head.body.length, Number(head.headers['content-length'])], [200, 0, plain.body.length]);
    assert.equal((await get('/training/')).status, 200);
    assert.equal((await get('/src/index.js')).status, 200, 'the separate files are there as well');
  } finally {
    await server.shut();
  }
});
