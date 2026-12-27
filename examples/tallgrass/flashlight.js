import { Component, Light, Vec3, clamp, damp } from '../../src/index.js';
import { LAYER } from './land.js';
import { sounds } from './effects.js';

const RANGE = 55;
const SEEN = LAYER.WORLD | LAYER.ENEMY | LAYER.REMAINS;

/** A light that shines wherever the player looks. Goes on the camera, after whatever moves it. */
export class Flashlight extends Component {
  on = false;

  onAttach() {
    this._light = new Light({ type: 'spot', color: '#ffe8c4', intensity: 0, range: RANGE, angle: 60, softness: 0.55 });
    // Tipped down a little, to show the ground ahead as well.
    this._lamp = this.scene.create({ parent: this.entity, rotation: [-5, 0, 0], components: [this._light] });
    this._distance = 12;
    this._power = 0;
  }

  toggle() {
    this.on = !this.on;
    sounds.click(this.engine?.audio, this.on);
  }

  onLateUpdate(dt) {
    this._power = damp(this._power, this.on ? 1 : 0, 26, dt);
    if (this._power < 0.004) { this._light.intensity = 0; return; }
    const { entity, scene } = this, forward = entity.forward(), up = entity.up();
    // The nearest thing in the beam counts, not only what is dead ahead: a strawman often stands lower down the slope.
    let nearest = RANGE;
    for (const lift of [0, -0.12, -0.25]) nearest = Math.min(nearest, scene.physics.raycast(entity.position, aim.copy(forward).addScaled(up, lift).normalize(), nearest, { mask: SEEN })?.distance ?? RANGE);
    this._distance = damp(this._distance, nearest, 9, dt);
    // It starts beyond the hands, or it would light those up and little else, but short of whatever is close by.
    const ahead = clamp(this._distance - 0.7, 0.35, 1.5);
    this._lamp.position.set(-0.18, -0.1, -ahead);
    // Turned down for things close by, the way eyes would get used to the glare.
    this._light.intensity = this._power * 5 * clamp(this._distance - ahead, 0.7, 11) ** 2;
  }
}

const aim = new Vec3();
