// Puts a page, its styles and all its modules into one file. Through a tunnel every request takes about half a second, and
// a module's own imports are only known once it has arrived, so loading them one by one takes many seconds.
import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const STYLE = /<link rel="stylesheet" href="([^":]+)">/g;
const SCRIPT = /<script type="module" src="([^":]+)"><\/script>/g;
/** The path in `import ... from './x.js'`, `export ... from './x.js'` and `import './x.js'`. */
const IMPORT = /(\bfrom\s*|^\s*import\s*)'(\.{1,2}\/[^']+)'/gm;

const pack = { br: promisify(brotliCompress), gzip: promisify(gzip) };
const resolve = (path, from) => new URL(path, `http://page${from}`).pathname;

/** Text that is safe inside a <script>. */
const quote = (value) => JSON.stringify(value).replace(/</g, '\\u003c');

/**
 * The modules keep their own scope and order: each becomes a file in the browser's memory, and an import map leads from
 * their names to those. Browsers without import maps load the separate files instead.
 */
const loader = (entry, src, modules) => `<script>{
  const files = ${quote(Object.fromEntries(modules))};
  const add = (type, text) => { const s = document.createElement('script'); s.type = type; if (text) s.textContent = text; else s.src = ${quote(src)}; document.body.append(s); };
  if (HTMLScriptElement.supports?.('importmap')) {
    const imports = {};
    for (const name in files) imports[name] = URL.createObjectURL(new Blob([files[name]], { type: 'text/javascript' }));
    add('importmap', JSON.stringify({ imports }));
    add('module', ${quote(`import '~${entry}';`)});
  } else add('module');
}</script>`;

/** Builds the page at `page`, a path as in an address. `read(path)` gives the text of a file. */
export async function bundle(page, read) {
  let html = await read(page);
  const styles = new Map();
  for (const [, href] of html.matchAll(STYLE)) styles.set(href, await read(resolve(href, page)));
  html = html.replace(STYLE, (_, href) => `<style>\n${styles.get(href)}</style>`);

  const scripts = new Map();
  for (const [, src] of html.matchAll(SCRIPT)) {
    const modules = new Map(), entry = resolve(src, page);
    const add = async (path) => {
      if (modules.has(`~${path}`)) return;
      modules.set(`~${path}`, '');
      const code = await read(path), found = [];
      const text = code.replace(IMPORT, (_, before, to) => { found.push(resolve(to, path)); return `${before}'~${found.at(-1)}'`; });
      // The name that the browser's tools and error messages show.
      modules.set(`~${path}`, `${text}\n//# sourceURL=${path}\n`);
      await Promise.all(found.map(add));
    };
    await add(entry);
    scripts.set(src, loader(entry, src, modules));
  }
  return html.replace(SCRIPT, (_, src) => scripts.get(src));
}

/** Keeps the finished pages, and builds one again as soon as any of its files has changed. `locate(path)` finds a file or gives null. */
export class Pages {
  constructor(locate) {
    this._locate = locate;
    this._made = new Map();
  }

  /** `{ tag, plain, br, gzip }` for a page. */
  async get(page) {
    let made = this._made.get(page);
    if (!made || !(await this._fresh(await made.catch(() => null)))) {
      // Visitors who arrive meanwhile wait for the same one.
      if (this._made.get(page) === made) this._made.set(page, this._make(page));
      made = this._made.get(page);
    }
    return made;
  }

  async _version(path) {
    const file = this._locate(path);
    if (!file) throw new Error(`${path} is not public`);
    const { mtimeMs, size } = await stat(file);
    return `${mtimeMs} ${size}`;
  }

  async _fresh(made) {
    if (!made) return false;
    const same = await Promise.all([...made.files].map(async ([path, version]) => (await this._version(path).catch(() => null)) === version));
    return same.every(Boolean);
  }

  async _make(page) {
    const files = new Map();
    const html = await bundle(page, async (path) => {
      files.set(path, await this._version(path));
      return readFile(this._locate(path), 'utf8');
    });
    const plain = Buffer.from(html);
    const [br, gz] = await Promise.all([
      pack.br(plain, { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_LGWIN]: 22, [constants.BROTLI_PARAM_SIZE_HINT]: plain.length } }),
      pack.gzip(plain, { level: 9 }),
    ]);
    return { files, tag: `W/"${createHash('sha256').update(plain).digest('base64url').slice(0, 24)}"`, plain, br, gzip: gz };
  }
}
