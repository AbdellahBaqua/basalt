// The player as seen from outside, for watching an agent or racing a friend: a rider on the board, and a camera that follows.
import { Component, Geometry, Material, MeshRenderer, Vec3, clamp, damp, lerp, smoothstep } from '../../src/index.js';
import * as looks from './looks.js';
import { dress } from './effects.js';

const cloth = (color) => new Material({ color, matte: true });
const trousers = cloth('#2c3340'), skin = cloth('#96613f'), wool = cloth('#e7c375'), shoe = cloth('#efe9dc');

const UP = new Vec3(0, 1, 0);
const LEG = 0.44, ARM = 0.29;

/**
 * Stands sideways on the board, bends its knees, leans into turns and pulls its feet up over a flip. In a race it holds
 * the weapon that `hero.weapon` names: 'sword', 'sniper' or 'bazooka'.
 */
export class Rider extends Component {
  hero = null;
  eyes = null;
  tricks = null;
  /** Of the jacket. */
  color = '#c2492c';

  onAttach() {
    const jacket = cloth(this.color);
    const part = (geometry, material) => this.scene.create({ parent: this.entity, components: [new MeshRenderer({ geometry, material })] });
    const limb = (radius, length, material) => part(Geometry.capsule(radius, length + radius * 2, 12), material);
    this.torso = part(Geometry.roundedBox([0.25, 0.56, 0.4], 0.1, 3), jacket);
    this.hips = part(Geometry.roundedBox([0.23, 0.22, 0.33], 0.09, 3), trousers);
    this.head = part(Geometry.sphere(0.115, 20), skin);
    this.hat = part(Geometry.roundedBox([0.235, 0.15, 0.235], 0.07, 3), wool);
    this.sides = [-1, 1].map((k) => ({
      k, thigh: limb(0.075, LEG, trousers), shin: limb(0.058, LEG, trousers), shoe: part(Geometry.roundedBox([0.27, 0.085, 0.11], 0.035, 3), shoe),
      upper: limb(0.056, ARM, jacket), lower: limb(0.047, ARM, jacket), hand: part(Geometry.sphere(0.055, 12), skin),
    }));
    this._crouch = this._tuck = this._lean = this._reach = this._down = this._guard = this._swing = 0;
    this._weapon = this._held = null;
  }

  /** Puts the weapon in its place and says where the hands go, the front one first. `tip` and `hip` are those of the body. */
  _hold(tip, hip, dt) {
    const { hero } = this, { weapon = null } = hero;
    if (weapon !== this._weapon) {
      this._held?.destroy();
      this._held = weapon && dress(this.scene.create({ parent: this.entity }), looks[weapon].body);
      this._weapon = weapon;
    }
    if (!weapon) return EMPTY;
    const held = this._held;
    if (weapon !== 'sword') {
      held.position.set(tip + (weapon === 'sniper' ? 0.2 : 0.16), hip + (weapon === 'sniper' ? 0.42 : 0.5), -0.06);
      held.rotation.setEuler(0, 0, 0);
      front.copy(held.position).add({ x: 0, y: -0.01, z: -0.32 });
      rear.copy(held.position);
      return BOTH;
    }
    this._guard = damp(this._guard, hero.guarding ? 1 : 0, 18, dt);
    this._swing = hero.swinging ? Math.min(1, this._swing + dt / 0.4) : 0;
    if (this._swing > 0) {
      // All the way around, from behind one side to behind the other.
      const a = lerp(-2, 2, smoothstep(0.05, 0.85, this._swing));
      blade.set(Math.sin(a), 0.12, -Math.cos(a));
      front.set(tip * 0.6, hip + 0.42, -0.06).addScaled(blade, 0.4);
    } else {
      blade.set(0.25, 1, lerp(-0.75, 0.55, this._guard));
      front.set(tip + 0.2, hip + lerp(0.22, 0.5, this._guard), lerp(-0.36, -0.22, this._guard));
    }
    span(held, front, rear.copy(front).add(blade));
    held.position.copy(front);
    return ONE;
  }

  onLateUpdate(dt) {
    const { hero, eyes, tricks, entity } = this, { board } = tricks, flying = !hero.grounded;
    entity.position.copy(hero.entity.position);
    entity.position.y -= 0.8;
    this._lean = damp(this._lean, clamp(hero.carve * 0.03, -0.5, 0.5), 8, dt);
    // Leans with the slope by half: people stay more upright than their boards.
    forward.set(-Math.sin(eyes.yaw), 0, -Math.cos(eyes.yaw));
    up.copy(UP).lerp(tricks._up, 0.5).normalize();
    side.crossVectors(forward, up).normalize();
    up.addScaled(side, -this._lean).normalize();
    back.copy(forward).addScaled(up, -forward.dot(up)).normalize().negate();
    side.crossVectors(up, back);
    entity.rotation.setFromBasis(side, up, back);

    this._tuck = damp(this._tuck, tricks.trick ? 1 : 0, 16, dt);
    this._crouch = damp(this._crouch, flying ? 0.1 : clamp(0.13 + hero.speedOverGround * 0.005 - hero.body.velocity.y * 0.004, 0.08, 0.32), 9, dt);
    this._reach = damp(this._reach, flying ? 1 : 0.25 + Math.abs(this._lean), 7, dt);

    // Everything below is measured from the deck: forward is -Z, and the rider faces +X.
    this._down = damp(this._down, tricks._lost > 0 ? 1 : 0, tricks._lost > 0 ? 16 : 5, dt);
    const lift = this._tuck * 0.3, hip = 0.8 - this._crouch - this._down * 0.3 + lift * 0.35, tip = 0.1 + this._crouch * 0.6 + this._down * 0.34;
    this.hips.position.set(-0.02, hip, 0);
    this.torso.position.set(tip * 0.45, hip + 0.35, -0.03);
    this.torso.rotation.setEuler(0, 0.5, -tip);
    this.hips.rotation.setEuler(0, 0.2, -tip * 0.4);
    const neck = [tip * 1.05, hip + 0.72, -0.05];
    this.head.position.set(...neck);
    this.hat.position.set(neck[0], neck[1] + 0.07, neck[2]);

    const grips = this._hold(tip, hip, dt);
    for (const s of this.sides) {
      const { k } = s;
      foot.set(0.02, 0.09 + lift, 0.25 * k);
      joint.set(-0.02, hip - 0.04, 0.09 * k);
      bend(joint, foot, LEG, knee, outward.set(1, 0, 0.35 * k));
      span(s.thigh, joint, knee);
      span(s.shin, knee, foot);
      s.shoe.position.set(0.05, 0.05 + lift, 0.25 * k);

      joint.set(tip * 0.75, hip + 0.55, 0.2 * k - 0.03);
      hand.set(tip + 0.12, hip + 0.2 + this._reach * 0.42, (0.36 + this._reach * 0.26) * k - 0.03);
      if (grips[k < 0 ? 0 : 1]) hand.copy(grips[k < 0 ? 0 : 1]);
      bend(joint, hand, ARM, knee, outward.set(-0.3, -1, 0));
      span(s.upper, joint, knee);
      span(s.lower, knee, hand);
      s.hand.position.copy(hand);
    }
    entity.active = this.shown !== false && !hero.fallen;
    if (board) board.position.y += 0.02;
  }
}

/** Where a knee or an elbow goes, for two bones of one length between `from` and `to`. `to` moves closer if it is out of reach. */
function bend(from, to, length, out, toward) {
  axis.copy(to).sub(from);
  const d = Math.min(axis.length(), length * 1.98);
  axis.normalize();
  to.copy(from).addScaled(axis, d);
  toward.addScaled(axis, -toward.dot(axis)).normalize();
  return out.copy(from).addScaled(axis, d / 2).addScaled(toward, Math.sqrt(Math.max(0, length * length - (d * d) / 4)));
}

/** Lays a limb, modeled upright around its middle, from one point to another. */
function span(entity, from, to) {
  entity.position.copy(from).lerp(to, 0.5);
  axis.copy(to).sub(from).normalize();
  across.set(axis.y, -axis.x, 0);
  if (across.lengthSq() < 1e-4) across.set(1, 0, 0);
  across.normalize();
  entity.rotation.setFromBasis(across, axis, rest.crossVectors(across, axis));
}

const [forward, up, side, back, foot, joint, knee, hand, outward, axis, across, rest, front, rear, blade] = Array.from({ length: 15 }, () => new Vec3());
const EMPTY = [null, null], ONE = [front, null], BOTH = [front, rear];

/** Follows from behind, along the way the ride goes rather than the way the rider looks, so that spins stay watchable. */
export class Chase extends Component {
  hero = null;
  camera = null;

  onAttach() { this.cut(); }

  /** Goes straight to its place, after a jump to another moment. */
  cut() { this._way = null; }

  onLateUpdate(dt) {
    const { hero, camera, entity } = this, p = hero.entity.position, v = hero.body.velocity, speed = hero.speedOverGround, { terrain } = this.scene;
    if (speed > 1.5) way.set(v.x, 0, v.z).normalize();
    else way.set(-Math.sin(hero.yaw), 0, -Math.cos(hero.yaw));
    const first = !this._way;
    if (first) {
      this._way = way.clone();
      this._height = p.y;
      this._wide = 0;
    }
    this._way.lerp(way, 1 - Math.exp(-3.2 * dt));
    if (this._way.lengthSq() < 1e-3) this._way.copy(way);
    this._way.normalize();
    // The height follows softly, so that jumps are seen as jumps.
    this._height = damp(this._height, p.y, 7, dt);
    this._wide = damp(this._wide, clamp(speed / 38, 0, 1), 2, dt);
    const d = this._way, distance = 4.6 + this._wide * 1.2;
    at.set(p.x - d.x * distance, this._height + 1.9, p.z - d.z * distance);
    const ground = Math.max(terrain.heightAt(at.x, at.z), terrain.heightAt(at.x + d.x * 1.5, at.z + d.z * 1.5));
    this._over = first ? 0 : damp(this._over, Math.max(0, ground + 1.1 - at.y), 8, dt);
    at.y = Math.max(at.y + this._over, ground + 0.6);
    entity.position.copy(at);
    const dx = p.x + d.x * 3 - at.x, dy = (p.y + this._height) / 2 + 0.35 - at.y, dz = p.z + d.z * 3 - at.z;
    entity.rotation.setEuler(Math.atan2(dy, Math.hypot(dx, dz)), Math.atan2(-dx, -dz), 0);
    camera.fov = 58 + this._wide * 16;
  }
}

const way = new Vec3(), at = new Vec3();
