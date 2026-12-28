# Basalt

A small 3D game engine for the browser, and two games made with it. WebGL2 and plain JavaScript: no dependencies, no build step, no image or model files.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

```
npm start
```

Then open one of these in Chrome, Edge or Firefox:

| Address | What it is |
| --- | --- |
| http://localhost:5173 | **Tallgrass**: first person, an endless grassy mountainside, needs a keyboard and mouse. The menu leads to online races, AI training and riding alone |
| http://localhost:5173/training/ | Watch a trained agent ride in Tallgrass |
| http://localhost:5173/examples/lamplighter/ | **Lamplighter**: roll a marble from lamp to lamp |
| http://localhost:5173/examples/hello.html | The smallest useful scene |

Play Tallgrass in a normal browser window. Previews built into other programs often can't capture the mouse; there, push the cursor to an edge to keep turning.

`npm test` runs the tests. They play both games without a screen.

## Tallgrass

| Key | Does |
| --- | --- |
| W A S D, Space | Walk, jump. There are 2 seconds between jumps |
| Shift (hold) | Glide. The land always runs downhill, so it never has to end. Looking to the side steers, S brakes |
| E while gliding | Kickflip. With A: heelflip. With D: 360 shove-it. With S: 360 flip |
| Turn all the way around in the air | 360 spin |
| Left mouse | Attack |
| Right mouse | Aim the pistol, or raise the sword to parry |
| 1, 2, Q or wheel | Pistol, sword |
| R | Reload |
| T | Flashlight |
| F | Light a cigarette, then hold to inhale |
| E at a stall with a red flag | Cigarette shop |
| M, N | Choose music, next song |
| Esc | Pause |

**Tricks.** Each one you land adds speed. Different tricks in one jump are worth more together, and a repeated one counts half. Come down in the middle of a flip and you lose about half your speed. A flip from the ground is a jump too, so it has the same 2 seconds of wait; in the air you can do as many as you have time for.

**Parry.** Raise the sword just as a strawman jabs, within 0.3 seconds before the fork lands. The blow does no harm, and the strawman reels for a moment in which every hit does double damage. Raised too early, the sword only halves the blow. It has to come from in front.

**Mountain.** The field drops 25 m for every 100 m in one direction, forever, and every run has a new direction, new hills and new ramps. Hit a ramp at speed and it throws you into the air. The other way is a walk uphill. `buildGame({ seed })` in `examples/tallgrass/game.js` brings back the same land each time.

**Ponds.** Riding through one takes half of your speed: 200 km/h become 100. They measure about 7.5 m from the middle to the shore, each has a shape of its own, and they lie in new places on every mountain. Go around them, or jump over.

**Sky platforms.** Three of them hang in the air behind every ramp: green, yellow and pink. Press Space right at the lip to reach the first one. Each adds 30 km/h and throws you just far enough for the next, but only in the direction you look, so look at the next one when you touch one. Miss it and you fall.

**Trees and rocks.** All of them are solid, treetops included. Riding straight into one stops you; brushing past one costs a little speed.

**Top speed.** 250 km/h, for everyone.

**Day, night and rain.** A day takes 12 minutes, about 4 of them dark, and a game starts in the late afternoon. Showers come every few minutes. They change what you see and hear, not how the game plays. `DAY_LENGTH` and the colors are at the top of `examples/tallgrass/skies.js`.

**Shop.** Strawmen drop 5 coins, big ones 15, and each trick landed earns 1. The brands are made up. They change how a cigarette looks, smokes and burns, and nothing else. Edit `BRANDS` in `examples/tallgrass/shop.js` to add your own.

**Music.** Paste a link to a YouTube video or playlist. Typing a song name opens YouTube's search in a new tab, where you copy the link; searching inside the game would need a Google API key. Songs play in YouTube's own player, which its rules require to stay visible. Nothing is loaded from YouTube until you play a song. Some videos can't be played outside YouTube, and the game says so.

Coins, songs and settings are kept in the browser's local storage.

## Race a friend

Everyone opens the same address in a browser. Where the game runs decides how well a race works:

| Where | Who can join | |
| --- | --- | --- |
| Hosted at Render | Anyone with the address, from anywhere | Always the same address, and no computer of yours has to be on |
| `npm run host` | Anyone in the same Wi-Fi | |
| `npm run online` | Anyone with the link, from anywhere | Good for showing the game to someone. Too slow for a race |

**Hosting it.** [Render](https://render.com) has a free plan that this fits into, and `render.yaml` holds the settings.

1. Push the project to GitHub.
2. Open `https://render.com/deploy?repo=` followed by the address of your repository, sign in and confirm.
3. When it is ready, Render shows the address of the game. Add `/#race` to it.

It runs in Frankfurt; `region` in `render.yaml` changes that, and the closer it is to the players, the better. After 15 minutes without visitors it goes to sleep, and the next visit takes about a minute to wake it. If your GitHub account is connected to Render, every push puts the new version online. Otherwise press Manual Deploy, then "Deploy latest commit". Any other host for Node.js works too, as long as it runs a single copy of `node tools/serve.mjs --hosted` that keeps going: the race room lives in its memory. Hosts that start a new copy whenever they like, such as Vercel, can put two players into two different rooms.

**Racing.**

1. Open the address, with `/#race` at the end. On your own computer it is http://localhost:5173/#race. Type your name and press Join.
2. Send the address under "Invite a friend". Your friend opens it, types a name and joins.
3. Choose the length and press Ready. The race starts 5 seconds after everyone is ready, and Unready stops the countdown. Another length needs a new Ready from everyone. If two or more are ready and someone else isn't, the race starts without them after 30 seconds.

Everyone starts side by side on the same mountain, which is new for every race, and the first one through the gate wins. The finish goes right across the mountain, so any way down counts. Gliding and tricks work as usual; strawmen and stalls stay away. Riders are solid and push each other away. Up to 8 can take part, and whoever comes in the middle of a race joins the next one. A connection that breaks off has 15 seconds to come back. A race ends when everyone is through, or a minute or more after the first.

**Lag.** Your own ride never waits for the network. The others are shown where they were about a tenth of a second ago, plus the time that messages take. Within 20 m they are shown where they should be by now, so that two riders who touch both notice it. The list of riders shows how long yours need to the server and back: under 100 ms is good, and over 300 ms the others will lag.

**The link.** `npm run online` gets it from [localhost.run](https://localhost.run), a free service that needs no account and nothing installed besides `ssh`, which is part of Windows, macOS and most Linux systems. The game's traffic goes through that service, and it is slow: with 20 messages a second, each took several seconds. The link is new every time and can change while you play; the page shows the current one. It stops working when you press Ctrl+C.

**Weapons.** A hit throws a rider off the board, just like a failed trick. For 2.5 seconds after that, nobody can hit them again.

| Weapon | Where from | How it works | Parry: raise the sword at most this long before it lands |
| --- | --- | --- | --- |
| Sword | Everyone has it | Left mouse button, reaches riders in front and beside you | 0.45 s |
| Sniper | Blue lights on the course | 2 shots. Hold the right mouse button to aim; you glide straight on meanwhile | 0.16 s |
| Bazooka | Orange lights on the course | 1 rocket, which follows the rider you look at, up to 1 km away | 0.35 s |

The right mouse button raises the sword. A ring closes in on the middle of the view when something is coming, and turns bright when it is time to parry. That only works with the sword in hand: Q or the mouse wheel swaps weapons. A new weapon takes the place of the last one, and lies on the course again 8 seconds after someone took it.

**What visitors can load.** The game's files (`index.html`, `src`, `examples` and `training`), and nothing else on the computer. Whoever knows the address can join the race.

**Loading.** Each request through the link takes about half a second or more, so the server puts a page, its styles and all its modules into one compressed file of about 130 KB (`server/bundle.mjs`). It does so by itself, and again after every edit. The separate files can still be loaded as well.

**In the same Wi-Fi.** The first time, Windows may ask whether Node.js may use the network: allow it for private networks. Some networks, such as those in schools and hotels, keep computers apart. Host the game at Render there.

**While racing.** Keep the game's window in front. Browsers slow down pages that are covered or in the background, and the rider slows down with them while the clock runs on.

If port 5173 is taken, add another one: `npm run online 5180`.

To try races without a second person, run `node tests/friend.mjs` while the server runs: it joins as another rider, and fights back.

## Train an agent to ride

An agent learns to glide and do tricks by itself, with reinforcement learning. On any computer with Node.js 20 or newer, and git:

```
git clone https://github.com/AbdellahBaqua/basalt
cd basalt
npm run train -- --name first
```

There is nothing to install and no graphics card involved: it trains on the processor, with all threads but one. Ctrl+C stops it and keeps what it has learned.

Agents ride on the bare mountain: without ponds, sky platforms and the speed limit, and with fewer trees and rocks than people get. Those came later, and agents that were trained before them wouldn't know what to do.

| Option | Does |
| --- | --- |
| `--name first` | Names the folder in `training/runs` for the results |
| `--set par=80` | Changes a setting, such as the reward. Can be used several times. `--help` lists them all |
| `--steps 5000000` | How many decisions to train for. The agent takes 10 per second of riding |
| `--minutes 60` | Stops after this long, whatever `--steps` says |
| `--workers 4` | How many threads to use |
| `--resume` | Goes on with the run of that name |
| `--seed 2` | Starts from other random numbers |

**Watch it.** Run `npm start` and open http://localhost:5173/training/, also while it is still training. It plays recordings from the training environment in the real game: before any training, at several points along the way, and the best so far. "Live, on a new land" lets the trained agent ride a mountain that nobody has seen before. Playback goes up to 16 times the normal speed. The repository comes with a small sample, trained for only 4 minutes: it has learned to find the way down, but no tricks. To watch on another computer, copy the run's folder into `training/runs` there, or commit it: a run is about 1 MB.

**Settings.** The Settings button on that page opens a panel for the reward, the rules and the learning. Changes to the reward show right away in the points and the graph of the ride on screen, so you can see what a reward would pay for before training with it. At the bottom is the command that trains with these settings, for any computer that has the project. A run keeps the settings it started with, also with `--resume`.

**Reward.** Points per second are the speed in km/h minus 50. At 80 km/h it earns 30 points a second, and standing still costs 50. In the settings you can move the 50, change what faster and slower are worth, and add points for tricks and crashes.

**Actions.** Ten times a second the agent chooses how fast to turn (7 ways), whether to push, coast or brake, and whether to jump or do one of the four flips. It always glides.

**What it sees.** Its speed, whether it is in the air, the trick and spin in progress, how long until it can jump again, the height of the ground at 48 points around it, and the 4 nearest things to run into. All of it is measured from the way it is moving. It isn't told the compass direction, its place on the map or which way the mountain runs, and every ride has a new mountain, so it has to read the ground instead of learning one direction by heart.

**How it relates to the game.** Training runs the game's own land, physics and tricks, and leaves out everything that is only there to be seen or heard. A recording holds the land's seed, the settings and every decision. The replay page feeds those to the full game, and a test checks that the ride comes out the same.

**Is it any good?** Lands 0 to 23 are kept for testing and never trained on; `log.csv` has the results over time. With the usual reward, riding straight down with only Shift held earns about 23 points per second there, and a simple hand-written rider that does one 360 flip in every jump earns about 117.

| File in `training` | Holds |
| --- | --- |
| `settings.js` | Every setting with its default and limits, and the reward |
| `pilot.js` | Actions, and what it sees |
| `env.js` | The training environment and recordings |
| `policy.js`, `ppo.js` | The neural networks, and the learning (PPO) |
| `train.mjs`, `worker.mjs` | The training program and its threads |
| `index.html`, `watch.js`, `panel.js`, `replay.js` | The replay page and its settings panel |

Changing the actions or what the agent sees makes earlier agents unusable. Changing the land or the physics makes earlier recordings wrong.

## Make something

```js
import { Engine, Scene, Component, Camera, Light, MeshRenderer, Geometry, Material, RigidBody, Shapes } from './src/index.js';

const engine = new Engine({ canvas: document.querySelector('canvas') });
const scene = engine.setScene(new Scene());

scene.create({ position: [0, 4, 10], rotation: [-15, 0, 0], components: [new Camera()] });
scene.create({ rotation: [-45, 35, 0], components: [new Light({ type: 'directional', intensity: 4 })] });

class Hop extends Component {
  onUpdate() {
    if (this.engine.input.wasPressed('jump')) this.entity.get(RigidBody).body.applyImpulse({ x: 0, y: 5, z: 0 });
  }
}

scene.create({ components: [new RigidBody({ type: 'static', shape: Shapes.box([20, 1, 20]) }), new MeshRenderer({ geometry: Geometry.box([20, 1, 20]), material: new Material({ color: '#7f8c8d' }) })] });
scene.create({
  position: [0, 5, 0],
  components: [new RigidBody({ shape: Shapes.sphere(0.5), mass: 1 }), new MeshRenderer({ geometry: Geometry.sphere(0.5), material: new Material({ color: '#c0563b' }) }), new Hop()],
});

engine.start();
```

A scene holds entities, and an entity holds components. A component can define `onStart`, `onUpdate(dt)`, `onFixedUpdate(dt)`, `onLateUpdate(dt)`, `onCollisionEnter(hit)`, `onTriggerEnter(hit)` and their counterparts. Forward is -Z, up is +Y, lengths are meters and entity rotations are degrees.

## What is in it

| Folder | Holds |
| --- | --- |
| `src/core` | Main loop, scenes, entities, components, input |
| `src/graphics` | Physically based rendering, shadows, a sky that can change while you play and lights the scene, fog, bloom, particles, instancing, resolution that adapts to the graphics card |
| `src/physics` | Rigid bodies, spheres, boxes, capsules, endless terrain, joints, raycasts, triggers, a character controller |
| `src/audio`, `src/assets` | Sound in space, made-up sound effects, glTF models, skeletal animation |
| `training` | The training environment, the learning and the replay page |
| `server` | The web server, the race room, and the link for friends |
| `examples`, `tests`, `tools` | The games, the tests, the commands that start things |

## Limits

- Bodies collide as spheres, boxes, capsules or terrain, not as arbitrary meshes.
- Point and spot lights cast no shadows.
- glTF files with morph targets or compression don't load. The glTF loader and skeletal animation have not been tried on many real models.
- Agents train on the processor only.
- In a race every rider's own computer works out their ride, measures their time, and says whom they hit and what they parried. That keeps the game quick on slow connections, but it wouldn't stop a cheater.
- Tallgrass has been checked up to 400 km from where you start, about 5 hours of gliding without a stop.
