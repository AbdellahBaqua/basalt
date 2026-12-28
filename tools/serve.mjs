// Serves the games and the race room. Browsers won't load ES modules from file:// pages.
// Usage: node tools/serve.mjs [port] [--host | --online | --hosted]
//   (nothing)  only this computer can connect
//   --host     everyone in the same network can connect, such as the same Wi-Fi
//   --online   makes a link that works from anywhere, but is too slow for a good race
//   --hosted   for a server in the internet: everyone who knows its address can connect
import { createWebServer, homeAddresses } from '../server/web.mjs';
import { Tunnel } from '../server/tunnel.mjs';

const words = process.argv.slice(2), has = (word) => words.includes(word);
const MODES = ['--host', '--online', '--hosted'];
const wrong = words.find((w) => !MODES.includes(w) && !/^\d{1,5}$/.test(w));
const port = Number(words.find((w) => /^\d+$/.test(w)) ?? process.env.PORT ?? 5173);
if (wrong || !(port > 0 && port < 65536) || MODES.filter(has).length > 1) {
  console.error('Usage: node tools/serve.mjs [port] [--host | --online | --hosted]');
  process.exit(1);
}
const command = has('--online') ? 'npm run online' : has('--host') ? 'npm run host' : 'npm start';

const server = createWebServer(), { room } = server;
server.on('error', (error) => {
  console.error(error.code === 'EADDRINUSE'
    ? `Port ${port} is in use, probably by another window that already runs the game. Close that one with Ctrl+C first, or use another port: ${command === 'npm start' ? `npm start ${port + 1}` : `${command} ${port + 1}`}`
    : error.message);
  process.exit(1);
});

function local() {
  console.log(`Open http://localhost:${port}`);
}

function host() {
  const links = homeAddresses().map((a) => `http://${a}:${port}/#race`);
  room.setHosting({ mode: 'wifi', links, note: links.length ? '' : 'This computer isn\u2019t connected to a network.' });
  console.log(`You:         http://localhost:${port}/#race`);
  for (const link of links) console.log(`Your friend: ${link}   (in the same network)`);
  console.log('\nIf Windows asks whether Node.js may use the network, allow it for private networks.\nKeep this window open while you play. Ctrl+C stops the game for everyone.');
}

function hosted() {
  room.setHosting({ mode: 'hosted' });
  console.log(`Ready on port ${port}`);
  // A new version is about to take over: say goodbye, so that nobody waits for this one to come back.
  process.on('SIGTERM', () => server.shut().then(() => process.exit(0)));
}

function online() {
  const tunnel = new Tunnel({
    port,
    onChange: ({ url, problem }) => {
      room.setHosting({ links: url ? [`${url}/#race`] : [], note: problem });
      console.log(url ? `Your friend: ${url}/#race` : problem);
    },
  });
  room.setHosting({ mode: 'online', links: [], note: '' });
  console.log(`You:         http://localhost:${port}/#race\n\nMaking a link for your friend...`);
  console.log('Whoever has the link can open the game and join, until you stop this with Ctrl+C.\n');
  tunnel.start();
  process.on('exit', () => tunnel.stop());
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, () => process.exit(0));
}

// Without --host or --hosted it can only be reached from this computer. The tunnel ends on this computer too.
const open = has('--host') || has('--hosted');
server.listen(port, open ? '0.0.0.0' : '127.0.0.1', has('--online') ? online : has('--hosted') ? hosted : has('--host') ? host : local);
