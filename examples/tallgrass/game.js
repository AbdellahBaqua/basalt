import { Camera, Component, DEG2RAD, Light, Scene, Vec3 } from '../../src/index.js';
import { createFlowers, createGrass, createGround, Land, Landmarks, Terrain, TILT } from './land.js';
import { growing } from './looks.js';
import { Effects, sounds } from './effects.js';
import { Eyes, Hero } from './player.js';
import { Hands } from './hands.js';
import { RaceHands } from './race/weapons.js';
import { pickupsOf } from './race/rules.js';
import { Horde } from './strawman.js';
import { Kiosks } from './shop.js';
import { TOP_SPEED, Tricks } from './tricks.js';
import { Skies } from './skies.js';
import { Skyway } from './sky.js';
import { Water } from './water.js';
import { Rain } from './rain.js';
import { Flashlight } from './flashlight.js';

/** Tells the grass where feet are, so it bends away from the player and the nearest strawmen. */
class Footfalls extends Component {
  hero = null;
  horde = null;

  onUpdate() {
    const p = this.hero.entity.position, low = p.y - 0.9 - this.scene.terrain.heightAt(p.x, p.z);
    growing.uFeet0 = [p.x, low < 0.4 ? p.y - 0.9 : 1e6, p.z, this.hero.gliding ? 1.15 : 0.75];
    const near = [...this.horde.alive].map((s) => ({ s, d: s.entity.position.distanceToSq(p) })).sort((a, b) => a.d - b.d);
    for (let i = 0; i < 3; i++) {
      const s = near[i]?.s;
      growing[`uFeet${i + 1}`] = s ? [s.entity.position.x, s.entity.position.y - 0.7 * s.size, s.entity.position.z, 0.7 * s.size] : [0, 1e6, 0, 0];
    }
  }
}

/** Wind in the ears, and the hiss and spray of a glide. */
class Rush extends Component {
  hero = null;
  effects = null;
  _owed = 0;

  onUpdate(dt) {
    const { hero } = this, v = hero.body.velocity, speed = v.length(), a = this.engine?.audio;
    this._wind ??= a?.noiseLoop({ frequency: 320, q: 0.6 });
    this._hiss ??= a?.noiseLoop({ frequency: 2200, q: 0.5, filter: 'bandpass' });
    this._wind?.set({ volume: 0.028 + Math.min(speed * speed * 0.00035, 0.24), frequency: 280 + speed * 28 });
    const sliding = hero.gliding && hero.grounded;
    this._hiss?.set({ volume: sliding ? Math.min(0.012 + speed * 0.0045 + Math.abs(hero.carve) * 0.005, 0.2) : 0, frequency: 1500 + speed * 60 });
    if (!sliding || speed < 4) return;
    this._owed += (speed * 1.6 + Math.abs(hero.carve) * 7) * dt;
    const n = Math.floor(this._owed);
    this._owed -= n;
    if (n) this.effects[hero.wading ? 'splash' : 'clippings'](tmp.copy(hero.entity.position).add({ x: 0, y: -0.8, z: 0 }), n, new Vec3(v.x * 0.35, 2.4, v.z * 0.35));
  }

  onDetach() {
    this._wind?.stop();
    this._hiss?.stop();
  }
}
const tmp = new Vec3();

/**
 * Builds a whole new game. It needs no screen: the tests run it as it is. `seed` picks the land and which way it runs down,
 * a new one each time unless it is given. `weather` is the `memory` of another game's skies. `driver` is a component that
 * moves the player instead of the keyboard and mouse. It rides on the bare land that agents have learned on: without ponds,
 * platforms in the sky and the speed limit, and with fewer trees and rocks. Without `view`, only what the ride depends on is
 * built: the land, the player, the tricks and whatever stands in the way. `lane` is for races: the player starts that many
 * meters to the right of the usual place, looking straight down the mountain, and there are no stalls. `length` is that of
 * the race, in meters: weapons lie along the course.
 */
export function buildGame({ scenery = true, view = true, weather = {}, seed = Math.floor(Math.random() * 2 ** 32), driver = null, lane = null, length = 0 } = {}) {
  const terrain = new Terrain(seed), { down } = terrain, racing = lane !== null;
  const scene = new Scene({
    gravity: [0, -12, 0], drawn: view,
    environment: { fog: { heightFalloff: 0.004, slope: [-TILT * down.x, -TILT * down.z] }, bloom: { strength: 0.05 }, vignette: 0.28 },
  });
  scene.terrain = terrain;
  const start = terrain.findStart(), full = driver === null;
  if (full) terrain.furnish(start);
  const away = racing ? terrain.facing : firstView(terrain, start);
  const place = start.clone();
  if (racing) {
    place.add({ x: -down.z * lane, y: 0, z: down.x * lane });
    place.y = terrain.heightAt(place.x, place.z);
  }
  scene.create({ name: 'Ground', components: [createGround(terrain)] });

  // The driver comes first, so that what it decides counts in the same step.
  const player = scene.create({ name: 'Player', position: place.clone().add({ x: 0, y: 0.95, z: 0 }), components: [...(driver ? [driver] : []), new Hero(full ? { limit: TOP_SPEED } : {})] });
  const hero = player.get(Hero);
  hero.yaw = away;

  // The first stall stands a few steps down the hill, facing the player, on the side of the view that leaves the way down free.
  const side = away - 0.5 * (Math.sin(terrain.facing - away) < 0 ? -1 : 1);
  const ahead = { x: -Math.sin(side) * 12, z: -Math.cos(side) * 12 };
  const first = { x: start.x + ahead.x, z: start.z + ahead.z, yaw: Math.atan2(-ahead.x, -ahead.z) };
  const kiosks = racing ? null : scene.create({ name: 'Kiosks', components: [new Kiosks({ focus: player, first, reach: view ? 2 : 1 })] }).get(Kiosks);
  const pickups = racing ? pickupsOf({ seed, length }).map((p) => {
    const x = start.x + down.x * p.far - down.z * p.side, z = start.z + down.z * p.far + down.x * p.side;
    return { ...p, position: new Vec3(x, terrain.heightAt(x, z) + 1.15, z) };
  }) : [];
  // What is far away only has to be there if someone can see it.
  const landmarks = scene.create({ name: 'Landmarks', components: [new Landmarks({ focus: player, start, kiosks, keep: pickups, dense: full, reach: view ? 8 : 2 })] }).get(Landmarks);
  if (full) hero.obstacles = (x, z, visit) => landmarks.obstacles(x, z, visit);
  const addTricks = (options) => player.add(new Tricks({ hero, ...(full ? { top: TOP_SPEED } : {}), ...options }));
  // After the tricks, so that nothing changes what a platform does to a rider in the same step.
  const addSkyway = (options) => (full ? scene.create({ name: 'Skyway', components: [new Skyway({ hero, ...options })] }).get(Skyway) : null);
  if (!view) return { scene, terrain, player, hero, tricks: addTricks(), skyway: addSkyway({ shown: false }), kiosks, landmarks, pickups, start };

  // The first light comes in low, and from one side of the first view: it shows the shape of the hills best.
  const light = scene.create({ name: 'Sun', components: [new Light({ type: 'directional' })] }).get(Light);
  const skies = scene.create({ name: 'Skies', components: [new Skies({ light, focus: player, facing: away - 118 * DEG2RAD, ...weather })] }).get(Skies);
  const effects = scene.create({ name: 'Effects', components: [new Effects()] }).get(Effects);

  const camera = new Camera({ fov: 62, near: 0.05, far: 1700 });
  const eyes = new Eyes({ hero, camera }), hands = new (racing ? RaceHands : Hands)({ hero, eyes, effects }), flashlight = new Flashlight();
  eyes.yaw = away;
  scene.create({ name: 'Camera', position: place.clone().add({ x: 0, y: 1.6, z: 0 }), components: [camera, eyes, hands, flashlight] });
  eyes.hands = hands;

  const horde = scene.create({ name: 'Horde', components: [new Horde({ hero, eyes, effects })] }).get(Horde);
  // Last on the player, so that it moves after the camera does.
  const tricks = addTricks({ eyes, effects }), skyway = addSkyway({ eyes, effects });

  if (scenery) {
    scene.create({ name: 'Land', components: [new Land({ focus: player })] });
    scene.create({ name: 'Grass', components: [createGrass(player, terrain)] });
    scene.create({ name: 'Flowers', components: [createFlowers(player, terrain)] });
    scene.create({ name: 'Water', components: [new Water({ focus: player })] });
    scene.create({ name: 'Senses', components: [new Footfalls({ hero, horde }), new Rush({ hero, effects }), new Rain({ skies, hero, eyes })] });
  }

  hero.onLand = (speed) => {
    eyes.dip(speed);
    sounds.land(scene.engine?.audio, Math.min(speed / 14, 1));
  };
  hero.onRam = () => eyes.shake(0.5);
  hero.onCrash = (speed) => {
    eyes.shake(Math.min(0.2 + speed / 40, 1));
    sounds.thud(scene.engine?.audio);
  };
  hero.onSplash = (speed) => {
    if (speed < 3) return;
    const v = hero.body.velocity;
    effects.splash(hero.entity.position.clone().add({ x: 0, y: -0.7, z: 0 }), Math.min(20 + Math.round(speed * 2), 90), new Vec3(v.x * 0.5, 5 + speed * 0.12, v.z * 0.5));
    sounds.splash(scene.engine?.audio, Math.min(speed / 45, 1));
    eyes.shake(Math.min(speed / 90, 0.4));
  };
  eyes.onStep = () => sounds.step(scene.engine?.audio);
  return { scene, terrain, player, hero, eyes, hands, flashlight, horde, effects, tricks, skyway, kiosks, landmarks, pickups, skies, start };
}

/** The direction with the longest drop, so the first thing the player sees is somewhere to go. */
function firstView(terrain, from) {
  let best = 0, drop = -Infinity;
  for (let i = 0; i < 24; i++) {
    const yaw = (i / 24) * Math.PI * 2, x = -Math.sin(yaw), z = -Math.cos(yaw);
    const d = from.y - Math.min(...[60, 130].map((r) => terrain.heightAt(from.x + x * r, from.z + z * r)));
    if (d > drop) { drop = d; best = yaw; }
  }
  return best;
}
