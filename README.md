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
| http://localhost:5173 | **Tallgrass**: first person, an endless grassy mountainside, needs a keyboard and mouse |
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

**Day, night and rain.** A day takes 12 minutes, about 4 of them dark, and a game starts in the late afternoon. Showers come every few minutes. They change what you see and hear, not how the game plays. `DAY_LENGTH` and the colors are at the top of `examples/tallgrass/skies.js`.

**Shop.** Strawmen drop 5 coins, big ones 15, and each trick landed earns 1. The brands are made up. They change how a cigarette looks, smokes and burns, and nothing else. Edit `BRANDS` in `examples/tallgrass/shop.js` to add your own.

**Music.** Paste a link to a YouTube video or playlist. Typing a song name opens YouTube's search in a new tab, where you copy the link; searching inside the game would need a Google API key. Songs play in YouTube's own player, which its rules require to stay visible. Nothing is loaded from YouTube until you play a song. Some videos can't be played outside YouTube, and the game says so.

Coins, songs and settings are kept in the browser's local storage.

## Train an agent to ride

An agent learns to glide and do tricks by itself, with reinforcement learning. On any computer with Node.js 20 or newer, and git:

```
git clone https://github.com/AbdellahBaqua/basalt
cd basalt
npm run train -- --name first
```

There is nothing to install and no graphics card involved: it trains on the processor, with all threads but one. Ctrl+C stops it and keeps what it has learned.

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
| `index.html`, `watch.js`, `panel.js`, `replay.js`, `rider.js` | The replay page and its settings panel |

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
| `examples`, `tests`, `tools` | The games, the tests, the local web server |

## Limits

- Bodies collide as spheres, boxes, capsules or terrain, not as arbitrary meshes.
- Point and spot lights cast no shadows.
- glTF files with morph targets or compression don't load. The glTF loader and skeletal animation have not been tried on many real models.
- Agents train on the processor only.
- Tallgrass has been checked up to 400 km from where you start, about 5 hours of gliding without a stop.
