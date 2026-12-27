// The day, the weather and the parry of the field game, without a screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Light, Vec3 } from '../src/index.js';
import { buildGame } from '../examples/tallgrass/game.js';

const SEED = Number(process.env.SEED ?? 1);
const DT = 1 / 60;
const DAY = 720;

function start(options) {
  const g = buildGame({ scenery: false, seed: SEED, ...options });
  g.horde.spawning = false;
  g.run = (seconds, each) => { for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(i * DT); g.scene.advance(DT); } };
  return g;
}

/** Where the light comes from. */
const lightFrom = (skies) => skies.light.entity.forward().negate();
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

test('the sun crosses the sky, sets, and leaves the night to the moon and the stars', () => {
  const { skies, scene } = start(), { environment } = scene;
  skies.change = Infinity;
  const seen = { day: 0, night: 0, stars: 0, high: 0 }, steps = DAY * 10;
  let brightest = 0, darkest = Infinity;
  for (let i = 0; i < steps; i++) {
    skies.onUpdate(0.1);
    const { intensity } = skies.light, up = lightFrom(skies).y, bright = environment.sky.brightness;
    if (intensity > 0.05) assert.ok(up > 0, `lit from below at ${skies.hour.toFixed(2)} h`);
    if (intensity > 2) seen.day++;
    if (environment.sky.stars > 0.9) { seen.stars++; if (intensity > 0.2) seen.night++; }
    seen.high = Math.max(seen.high, up);
    brightest = Math.max(brightest, bright);
    darkest = Math.min(darkest, bright);
  }
  assert.ok(seen.day / steps > 0.45 && seen.day / steps < 0.65, `daylight for ${(100 * seen.day) / steps}% of the time`);
  assert.ok(seen.stars / steps > 0.2, `stars for ${(100 * seen.stars) / steps}% of the time`);
  assert.ok(seen.night > seen.stars * 0.8, 'the moon should be up for most of the night');
  assert.ok(seen.high > 0.9, 'the sun should get high at noon');
  assert.ok(brightest / darkest > 3 && darkest > 0.12, `brightness from ${darkest} to ${brightest}`);
  assert.ok(Math.abs(skies.hour - 16.5) < 0.1, 'a day later it should be the same time');
});

test('nothing in the sky ever jumps from one frame to the next, through any weather', () => {
  const { skies, scene } = start(), { environment } = scene;
  let last = null;
  for (let i = 0; i < (DAY + 60) * 60; i++) {
    // A shower at sunset, one at night and one at sunrise.
    if (i % (150 * 60) === 0) skies.change = 0;
    skies.onUpdate(DT);
    const { sky, fog, exposure, particleLight } = environment, from = lightFrom(skies), { intensity } = skies.light;
    const light = skies.light.color.map((c) => c * intensity);
    const now = [sky.brightness, sky.clouds, sky.stars, sky.glowStrength, exposure, particleLight, fog.density * 100, ...light.map((c) => c / 4), ...['zenith', 'horizon', 'ground', 'cloudColor'].flatMap((k) => sky[k])];
    if (last) {
      now.forEach((v, k) => { assert.ok(Number.isFinite(v)); assert.ok(Math.abs(v - last.now[k]) < 0.006, `value ${k} went from ${last.now[k]} to ${v} at ${skies.hour.toFixed(3)} h`); });
      // The one light changes places between sun and moon, but only while it is out.
      if (from.dot(last.from) < 0.9999) assert.ok(Math.max(intensity, last.intensity, sky.glowStrength) < 0.03, `the light jumped while on, at ${skies.hour.toFixed(3)} h`);
    }
    last = { now, from, intensity };
  }
});

test('showers come now and then, clouds first, and the ground dries slowly', () => {
  const { skies, scene } = start(), overcast = [];
  let wetTime = 0, showers = 0, was = 0, first = null, cloudsAtFirstDrop = 0;
  for (let t = 0; t < 3600; t += 0.1) {
    skies.onUpdate(0.1);
    const { rain } = skies;
    if (rain > 0.1) { wetTime += 0.1; overcast.push(skies.light.intensity); }
    if (rain > 0 && was === 0) { showers++; first ??= t; cloudsAtFirstDrop = skies.gloom; }
    was = rain;
  }
  assert.ok(first > 45 && first < 140, `first rain after ${first?.toFixed(0)} s`);
  assert.ok(showers >= 9 && showers <= 24, `${showers} showers in an hour`);
  assert.ok(wetTime / 3600 > 0.12 && wetTime / 3600 < 0.42, `raining ${((100 * wetTime) / 3600).toFixed(0)}% of the time`);
  assert.ok(cloudsAtFirstDrop > 0.5);
  assert.ok(Math.max(...overcast) < 4, 'clouds should hold back the sun');

  Object.assign(skies, { raining: true, change: Infinity });
  for (let i = 0; i < 400; i++) skies.onUpdate(0.1);
  assert.ok(skies.rain > 0.99 && skies.wet > 0.95 && scene.environment.sky.clouds > 1);
  Object.assign(skies, { raining: false, change: Infinity });
  for (let i = 0; i < 160; i++) skies.onUpdate(0.1);
  assert.ok(skies.rain < 0.01 && skies.wet > 0.6, `ground is ${skies.wet} wet just after the rain`);
  for (let i = 0; i < 600; i++) skies.onUpdate(0.1);
  assert.equal(skies.wet, 0);
});

test('the clock stands still on the title screen, and the next game picks up the time and the weather', () => {
  const g = start();
  g.skies.running = false;
  g.run(1);
  assert.equal(g.skies.hour, 16.5);
  g.skies.running = true;
  Object.assign(g.skies, { hour: 23.25, raining: true, gloom: 0.8, wet: 0.5, change: 12 });
  const next = start({ weather: g.skies.memory });
  assert.deepEqual(next.skies.memory, g.skies.memory);
  const noon = start({ weather: { hour: 12 } }).scene.environment.sky.brightness, { brightness } = next.scene.environment.sky;
  assert.ok(brightness < noon * 0.6, `dark from the first frame: ${brightness.toFixed(2)}, and ${noon.toFixed(2)} at noon`);
});

/** A strawman in front of the player, who holds the sword. `blow` winds it up and calls back until it has struck. */
function duel({ size = 1, behind = false } = {}) {
  const g = start();
  g.run(0.4);
  g.hands.take('sword');
  g.run(0.7);
  const p = g.hero.body.position, yaw = g.hero.yaw + (behind ? Math.PI : 0);
  const s = g.horde.spawn({ x: p.x - Math.sin(yaw) * 1.9, z: p.z - Math.cos(yaw) * 1.9 }, size);
  s.yaw = yaw + Math.PI;
  g.parried = 0;
  g.hands.onParry = () => g.parried++;
  /** Raises the sword `lead` seconds before the blow would land; null for never. */
  g.blow = (lead) => {
    s._enter('windup');
    g.hands.aiming = false;
    g.run(0.9, (t) => { g.hands.aiming = lead !== null && t >= 0.59 - lead && t < 0.8; });
    g.hands.aiming = false;
  };
  return { g, s };
}

test('raising the sword just in time parries: no harm done, and the strawman reels', () => {
  for (const lead of [0.06, 0.15, 0.25]) {
    const { g, s } = duel();
    g.blow(lead);
    assert.equal(g.parried, 1, `${lead} s before the blow`);
    assert.equal(g.hero.health, 100);
    assert.equal(s.state, 'reel');
  }
});

test('too early only takes the edge off, too late or from behind does nothing', () => {
  for (const [lead, options, health] of [[0.5, {}, 92.5], [null, {}, 85], [0.15, { behind: true }, 85]]) {
    const { g, s } = duel(options);
    g.blow(lead);
    assert.equal(g.parried, 0);
    assert.equal(g.hero.health, health, `raised ${lead} s before, ${JSON.stringify(options)}`);
    assert.notEqual(s.state, 'reel');
  }
});

test('hammering the button does not parry', () => {
  const { g, s } = duel();
  s._enter('windup');
  let parries = 0;
  g.hands.onParry = () => parries++;
  // Up for 0.1 s, down for 0.1 s: only the first raise and one half a second later can count.
  let sharp = 0;
  g.run(2, (t) => { g.hands.aiming = t % 0.2 < 0.1; if (g.hands.guard?.sharp && g.hands.guard.t === 0) sharp++; });
  assert.ok(sharp <= 5, `${sharp} sharp raises in 2 s`);
});

test('a reeling strawman takes double damage: one cut fells it', () => {
  const { g, s } = duel();
  g.blow(0.15);
  assert.equal(s.state, 'reel');
  const d = Vec3.from(s.body.position).sub(g.eyes.entity.position);
  g.eyes.yaw = g.hero.yaw = Math.atan2(-d.x, -d.z);
  g.eyes.pitch = Math.atan2(d.y + 0.3, Math.hypot(d.x, d.z));
  g.hands.attack();
  g.run(0.5);
  assert.ok(!s.alive, `${s.health} health left`);
});

test('the sword can cut while the parry button is held, no faster than without, and goes back up', () => {
  const cuts = (held) => {
    const { g, s } = duel();
    s.entity.destroy();
    g.horde.alive.delete(s);
    let count = 0, swing = null;
    g.hands.aiming = held;
    g.run(0.3);
    if (held) assert.ok(g.hands.guard, 'the sword should be up');
    g.run(4, () => { g.hands.attack(); if (g.hands._swing && g.hands._swing !== swing) { swing = g.hands._swing; count++; } });
    g.run(1);
    assert.equal(g.hands.guard !== null, held);
    return count;
  };
  const free = cuts(false), held = cuts(true);
  assert.ok(held >= 7, `${held} cuts in 4 s`);
  assert.ok(Math.abs(held - free) <= 1, `${held} cuts with the button held, ${free} without`);
});

test('the flashlight shines where the player looks, and turns itself down for things close by', () => {
  const g = start(), lights = () => [...g.scene.query(Light)].filter((l) => l.type === 'spot');
  g.run(0.5);
  assert.equal(lights()[0].intensity, 0, 'off to begin with');
  g.flashlight.toggle();
  g.eyes.pitch = 0;
  g.run(1);
  const [light] = lights(), far = light.intensity;
  assert.ok(light.entity.forward().dot(g.eyes.entity.forward()) > 0.99);
  g.eyes.yaw = g.hero.yaw += 1.2;
  g.eyes.pitch = -1.3;
  g.run(1);
  assert.ok(light.entity.forward().dot(g.eyes.entity.forward()) > 0.99, 'turns along with the view');
  assert.ok(light.intensity > 0 && light.intensity < far / 10, `${light.intensity.toFixed(1)} at the feet, ${far.toFixed(1)} into the distance`);
  g.flashlight.toggle();
  g.run(0.5);
  assert.equal(light.intensity, 0);
});

test('it is dark at night and not at noon', () => {
  for (const [hour, dark] of [[0, true], [12, false], [16.5, false], [22, true]]) assert.equal(start({ weather: { hour } }).skies.dark, dark, `${hour} h`);
});

test('the pistol still aims with the same button, and does not guard', () => {
  const g = start();
  g.run(0.4);
  g.hands.aiming = true;
  g.run(0.6);
  assert.ok(g.hands.aim > 0.95);
  assert.equal(g.hands.guard, null);
});
