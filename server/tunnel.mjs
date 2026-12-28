// A link that works from anywhere, without an account or anything to install: https://localhost.run passes visitors on to
// this computer through an SSH connection that this computer opens, so the router and the firewall need no changes.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HOST = 'localhost.run';

/**
 * The key of the service is kept in `localhost.run.keys`, checked against https://localhost.run/docs/security, so that
 * nobody else can answer in its place. The option takes names relative to the folder that ssh runs in. The service doesn't
 * ask who is calling, so the user's own keys are never shown to it.
 */
const options = (port) => [
  '-T', '-F', 'none', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'UserKnownHostsFile=localhost.run.keys',
  '-o', 'PubkeyAuthentication=no', '-o', 'ExitOnForwardFailure=yes', '-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=20', '-o', 'ServerAliveCountMax=3',
  '-R', `80:127.0.0.1:${port}`, `nokey@${HOST}`,
];

export class Tunnel {
  /** The address for visitors, or null while there is none. */
  url = null;
  /** What is in the way, in words for the user. */
  problem = '';

  /** `onChange` runs whenever `url` or `problem` is new. */
  constructor({ port, onChange, command = 'ssh', args = options(port), wait = 3000 }) {
    Object.assign(this, { onChange, command, args, wait, _stopped: true });
  }

  start() {
    this._stopped = false;
    this._run();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._again);
    this._child?.kill();
  }

  _set(url, problem) {
    if (this._stopped || (url === this.url && problem === this.problem)) return;
    this.url = url;
    this.problem = problem;
    this.onChange?.(this);
  }

  _run() {
    // The input stays open: the service takes the end of it for a goodbye.
    const child = (this._child = spawn(this.command, this.args, { cwd: fileURLToPath(new URL('.', import.meta.url)), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }));
    let said = '', failed = false;
    child.stdin.on('error', () => {});
    const listen = (data) => {
      said += data;
      // The service gives out a new address now and then. The last one counts, once all of it has arrived.
      const found = said.match(/https:\/\/(?:[a-z0-9-]+\.)+lhr\.[a-z]+(?=\s)/g);
      if (found) this._set(found.at(-1), '');
      // A long picture of a QR code follows each address, so this comes last.
      said = said.slice(-2000);
    };
    child.stdout.on('data', listen);
    child.stderr.on('data', listen);
    child.on('error', (error) => {
      failed = true;
      this._set(null, error.code === 'ENOENT' ? 'This needs the program "ssh", which this computer doesn\u2019t have. Windows 10 and 11 have it under Settings, Optional features, OpenSSH Client.' : error.message);
    });
    child.on('close', () => {
      if (this._stopped || failed) return;
      const reason = said.replace(/\x1b\[[\d;]*m/g, '').trim().split('\n').at(-1).trim().slice(0, 200);
      this._set(null, this.url || !reason ? `The connection to ${HOST} broke off. Trying again.` : `No link from ${HOST} yet: ${reason}`);
      this._again = setTimeout(() => this._run(), this.wait);
    });
  }
}
