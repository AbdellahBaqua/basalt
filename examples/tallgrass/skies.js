import { Component, DEG2RAD, RAD2DEG, Vec3, clamp, color, lerp, smoothstep } from '../../src/index.js';
import { growing, ground } from './looks.js';

/** Seconds from one noon to the next. */
const DAY_LENGTH = 720;
/** Late afternoon, so that the first sunset isn't far off. */
export const START_HOUR = 16.5;
const LATITUDE = 40 * DEG2RAD;
/** How far the paths of the sun and the moon lean toward the pole. More makes for longer days. */
const SUN_TILT = 20 * DEG2RAD, MOON_TILT = 12 * DEG2RAD;
/** Height of the sun, in degrees, at which the moon takes over as the one light with shadows. Neither gives any then. */
const HANDOVER = -6;

/** What the sky looks like with the sun at a given height in degrees. In between, it is a blend of two rows. */
const LOOKS = [
  { sun: -11, zenith: '#1d2f61', horizon: '#566c9c', ground: '#262c38', glow: '#a9c0ee', glowStrength: 0.22, cloudColor: '#5f7199', brightness: 0.31, light: '#000000', strength: 0, exposure: 1.75 },
  { sun: HANDOVER, zenith: '#2a3f7c', horizon: '#7f7ba0', ground: '#333645', glow: '#e08a78', glowStrength: 0, cloudColor: '#6f6f93', brightness: 0.36, light: '#ff5a26', strength: 0, exposure: 1.45 },
  { sun: -2, zenith: '#30508f', horizon: '#d9a08c', ground: '#4a4545', glow: '#ff7440', glowStrength: 0.75, cloudColor: '#c98c8c', brightness: 0.52, light: '#ff5a26', strength: 0, exposure: 1.18 },
  { sun: 3, zenith: '#2d5a9e', horizon: '#eab98e', ground: '#565040', glow: '#ff8c3e', glowStrength: 1.2, cloudColor: '#ffb48a', brightness: 0.74, light: '#ff8a42', strength: 2.6, exposure: 1.02 },
  { sun: 12, zenith: '#255caa', horizon: '#dccbb2', ground: '#59583b', glow: '#ffae58', glowStrength: 1, cloudColor: '#ffdcb4', brightness: 0.95, light: '#ffb86e', strength: 4, exposure: 0.97 },
  { sun: 29, zenith: '#1f5cb0', horizon: '#c9d3d6', ground: '#59603a', glow: '#ffc67a', glowStrength: 0.8, cloudColor: '#fff0da', brightness: 1.05, light: '#ffdca6', strength: 4.6, exposure: 0.95 },
  { sun: 62, zenith: '#2262b9', horizon: '#c4d8e4', ground: '#5d6740', glow: '#fff0d2', glowStrength: 0.45, cloudColor: '#ffffff', brightness: 1.08, light: '#fff3df', strength: 4.9, exposure: 0.92 },
].map((row) => Object.fromEntries(Object.entries(row).map(([key, v]) => [key, typeof v === 'string' ? color(v) : v])));

const mix = (a, b, t) => (Array.isArray(a) ? a.map((v, i) => lerp(v, b[i], t)) : lerp(a, b, t));
const luminance = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const MOONLIGHT = color('#a9c5ff');

function lookAt(height) {
  let i = 0;
  while (i < LOOKS.length - 2 && height > LOOKS[i + 1].sun) i++;
  const a = LOOKS[i], b = LOOKS[i + 1], t = clamp((height - a.sun) / (b.sun - a.sun), 0, 1);
  return Object.fromEntries(Object.keys(a).map((key) => [key, mix(a[key], b[key], t)]));
}

/** Direction toward something in the sky, with its hour angle in radians: 0 when it is highest. x is east, z is south. */
function onDome(angle, tilt, out) {
  return out.set(
    -Math.cos(tilt) * Math.sin(angle),
    Math.sin(LATITUDE) * Math.sin(tilt) + Math.cos(LATITUDE) * Math.cos(tilt) * Math.cos(angle),
    -(Math.cos(LATITUDE) * Math.sin(tilt) - Math.sin(LATITUDE) * Math.cos(tilt) * Math.cos(angle)),
  );
}
const hourAngle = (hour) => ((hour - 12) / 12) * Math.PI;

/** Brightness of the scene as a whole, for the things that no light falls on. */
const daylight = (look, sunlight) => (luminance(look.horizon) + luminance(look.zenith)) * 0.5 * look.brightness + sunlight * 0.1;

/**
 * Time of day and weather: moves the sun and the moon, colors the sky to match, and now and then brings a shower.
 * It changes nothing but looks and sound; the game plays the same in any weather.
 */
export class Skies extends Component {
  /** The one directional light. It stands in for the sun by day and for the moon by night. */
  light = null;
  /** The haze lies on the mountainside, and goes down it along with this entity. */
  focus = null;
  /** Compass direction of the sun at START_HOUR, in radians: the light then comes from (sin, cos) in x and z. */
  facing = 0;
  /** Stops the clock, for the title screen. */
  running = true;

  hour = START_HOUR;
  /** Whether a shower is on its way or here. */
  raining = false;
  /** Seconds until that changes. */
  change = 70 + Math.random() * 40;
  /** 0 is a fair sky, 1 is solid cloud. */
  gloom = 0;
  /** 0 is dry ground, 1 is soaked. It lags behind the rain. */
  wet = 0;

  onAttach() {
    onDome(hourAngle(START_HOUR), SUN_TILT, sun);
    this._turn = this.facing - Math.atan2(sun.x, sun.z);
    this._drift = 0;
    this._apply();
  }

  /** Whether it is dark enough for a flashlight to be of use. */
  get dark() { return this._height < -3; }

  /** How hard it rains, 0 to 1. The clouds come first. */
  get rain() { return smoothstep(0.55, 1, this.gloom); }

  /** What to hand to the next game, so that time doesn't start over. */
  get memory() {
    const { hour, raining, change, gloom, wet } = this;
    return { hour, raining, change, gloom, wet };
  }

  onUpdate(dt) {
    if (this.running) {
      this.hour = (this.hour + (dt * 24) / DAY_LENGTH) % 24;
      this.change -= dt;
      if (this.change <= 0) {
        this.raining = !this.raining;
        this.change = this.raining ? 50 + Math.random() * 40 : 130 + Math.random() * 130;
      }
      this.gloom = clamp(this.gloom + (this.raining ? dt : -dt) / 14, 0, 1);
      this.wet = clamp(this.wet + (this.rain * 0.12 - (1 - this.rain) * 0.02) * dt, 0, 1);
      this._drift += dt * 0.0022;
    }
    this._apply();
  }

  _apply() {
    const height = Math.asin(clamp(onDome(hourAngle(this.hour), SUN_TILT, sun).y, -1, 1)) * RAD2DEG;
    this._height = height;
    const look = lookAt(height), gloom = smoothstep(0, 1, this.gloom), night = height < HANDOVER;

    let { strength, light: tint } = look, from = sun;
    strength *= smoothstep(0, 4, height); // Gone by the time it touches the horizon.
    if (night) {
      from = onDome(hourAngle(this.hour) + Math.PI, MOON_TILT, moon);
      tint = MOONLIGHT;
      strength = 1.35 * smoothstep(HANDOVER, HANDOVER - 6, height) * smoothstep(0, 0.2, from.y);
    }
    strength *= 1 - 0.9 * gloom;
    this.light.color = tint;
    this.light.intensity = strength;
    this.light.entity.rotation.setEuler(-Math.asin(clamp(from.y, -1, 1)), Math.atan2(from.x, from.z) + this._turn, 0);

    // Under solid cloud the colors go, and only light and dark are left.
    const dull = luminance(look.horizon) * 0.7 + luminance(look.zenith) * 0.3, grey = [dull * 0.92, dull * 0.99, dull * 1.08], shade = (k) => grey.map((c) => c * k);
    const { environment } = this.scene, brightness = look.brightness * (1 + lerp(-0.18, 0.7, smoothstep(0, -9, height)) * gloom);
    environment.updateSky({
      zenith: mix(look.zenith, shade(0.62), 0.92 * gloom),
      horizon: mix(look.horizon, shade(0.95), 0.92 * gloom),
      ground: mix(look.ground, shade(0.3), 0.5 * gloom),
      cloudColor: mix(look.cloudColor, shade(0.72), 0.95 * gloom),
      glow: look.glow, glowStrength: look.glowStrength * (1 - 0.95 * gloom),
      clouds: lerp(0.36, 1.12, gloom), cloudTurn: this._drift,
      brightness, stars: smoothstep(-5, -12, height) * (1 - gloom),
    });
    environment.fog.density = lerp(0.0017, 0.0062, gloom);
    environment.fog.baseHeight = this.scene.terrain.baseAt(this.focus.position.x, this.focus.position.z);
    environment.exposure = look.exposure;
    environment.particleLight = clamp(daylight({ ...look, brightness }, strength * luminance(tint)) / FAIR, 0.03, 1.1);
    growing.uWet = ground.uniforms.uWet = this.wet;
  }
}

const sun = new Vec3();
const moon = new Vec3();
/** The light that the colors of dust, smoke and straw were picked for. */
const FAIR = (() => { const look = lookAt(29); return daylight(look, look.strength * luminance(look.light)); })();
