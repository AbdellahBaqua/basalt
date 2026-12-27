// Runs the tests: node tools/test.mjs [part of a file name]
// It names every file itself. Left to search, Node takes any script for a test if the project's own folder is called "test",
// and versions disagree on what a folder or a pattern on the command line means.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('../tests/', import.meta.url)), part = process.argv[2] ?? '';
const files = readdirSync(folder).filter((f) => f.endsWith('.test.mjs') && f.includes(part)).map((f) => join(folder, f));
if (!files.length) {
  console.error(`No test file has "${part}" in its name.`);
  process.exit(1);
}
process.exit(spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1);
