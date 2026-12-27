import { color } from '../math/util.js';

/**
 * Sky, ambient light, fog and final image settings for a scene.
 *
 * The sky lights the scene as well as filling the background. It can change all the time: what you see follows
 * at once, and the light it casts follows within half a second, worked out a little per frame.
 */
export class Environment {
  constructor({ sky, fog, exposure = 1, bloom, vignette = 0.25, ambient = 1 } = {}) {
    this.sky = {};
    this.updateSky({
      zenith: '#3f6fa8', horizon: '#bcd3e6', ground: '#5d6470',
      /** Color and strength of the haze around the sun; its direction comes from the directional light. */
      glow: '#ffe2b8', glowStrength: 0.5,
      cloudColor: '#ffffff', clouds: 0.4,
      /** How far the clouds have drifted around the sky, in radians. */
      cloudTurn: 0,
      /** Multiplies everything above, and the light it casts, without any delay. */
      brightness: 1,
      stars: 0,
      ...sky,
    });
    /** Multiplies the light that comes from the sky. */
    this.ambient = ambient;
    this.fog = {
      density: 0,
      /** How quickly fog thins out with height above `baseHeight`; 0 fills all heights evenly. */
      heightFalloff: 0,
      baseHeight: 0,
      /** How much the layer of fog rises per meter along x and z, for land that slopes as a whole. */
      slope: [0, 0],
      ...fog,
    };
    /** Multiplies the color of particles that don't glow. No light falls on those, so dim them in the dark. */
    this.particleLight = 1;
    this.exposure = exposure;
    this.bloom = { strength: 0.06, ...bloom };
    this.vignette = vignette;
  }

  /** Merges changes into the sky. Colors can be given in any form that `color()` takes. */
  updateSky(changes) {
    Object.assign(this.sky, changes);
    for (const key of ['zenith', 'horizon', 'ground', 'glow', 'cloudColor']) this.sky[key] = color(this.sky[key]);
  }
}
