// The course itself: what is where, and what it does. Nothing here touches the page or the GPU,
// so tests/level.test.mjs can play it from start to finish without a browser.
import {
  Scene, Component, MeshRenderer, Light, ParticleEmitter, RigidBody, Shapes, PointJoint, Vec3, Quat, Random, Ease,
} from '../../src/index.js';
import { materials as M, meshes, makeGlass, dusk } from './looks.js';
import { Player } from './player.js';

export const BALL_RADIUS = 0.5;
const SCENERY = { layer: 2 | 1, friction: 0.9 };
const PIER_DEPTH = 46;

/**
 * Builds a fresh run.
 * `events` may hold: onLamp(lit, total), onSpark(count, total), onFall(), onLocked(remaining), onWin().
 */
export function buildLevel(events = {}) {
  const scene = new Scene({ gravity: [0, -18, 0], environment: dusk });
  const level = { scene, lamps: [], sparks: 0, sparkTotal: 0, checkpoint: new Vec3(0, BALL_RADIUS + 0.05, 2), won: false, events };

  scene.create({
    name: 'Sun', rotation: [-17, 128, 0],
    components: [new Light({ type: 'directional', color: '#ffbe86', intensity: 4.6 })],
  });

  level.player = scene.create({
    name: 'Marble', position: level.checkpoint, tags: ['player'],
    components: [
      new MeshRenderer({ geometry: meshes.ball(BALL_RADIUS), material: M.marble }),
      new RigidBody({ shape: Shapes.sphere(BALL_RADIUS, { friction: 1.1 }), mass: 5, linearDamping: 0.03, angularDamping: 0.2, canSleep: false, continuous: true }),
      new Player(),
      new Respawn({ level }),
    ],
  });

  // ---- 1. A quiet start, then a ramp ----
  slab(scene, [0, 0, 0], [12, 1.2, 12]);
  lamp(level, [3.2, 0, -4.4], [0, -4], [12, 1.5]);
  ramp(scene, [0, 0, -6], [0, 2, -14], 6);

  // ---- 2. A wall of crates to smash through ----
  slab(scene, [0, 2, -20], [10, 1.2, 12]);
  for (let row = 0; row < 4; row++) {
    for (let i = 0; i < 5 - row; i++) crate(scene, [(i - (4 - row) / 2) * 1.08, 2.5 + row, -18.5]);
  }
  spark(level, [0, 6.6, -18.5]);
  spark(level, [-3.8, 2.7, -22]);
  lamp(level, [3.6, 2, -24.6], [0, -24.4], [10, 1.5]);

  // ---- 3. A narrow beam ----
  slab(scene, [0, 2, -32], [1.7, 1, 12], { pier: 1.1 });
  for (const z of [-29, -32, -35]) spark(level, [0, 2.7, z]);
  slab(scene, [0, 2, -41], [6, 1.2, 6]);
  lamp(level, [-2.3, 2, -43.2], [0, -39.4], [6, 1.5]);

  // ---- 4. A stone that ferries you across ----
  platform(scene, [5.3, 2, -41], [13.0, 2, -41], [4, 0.6, 4], 7);
  spark(level, [9.2, 3.6, -41]);
  slab(scene, [19.3, 2, -41], [8, 1.2, 8]);
  lamp(level, [22.5, 2, -37.8], [16.6, -41], [1.5, 8]);

  // ---- 5. A bridge of loose planks ----
  bridge(scene, [19.3, 2, -45], [19.3, 2, -59], 13, 2.8);
  for (const z of [-48.5, -52, -55.5]) spark(level, [19.3, 2.1, z]);

  // ---- 6. The sweeper ----
  slab(scene, [19.3, 2, -65], [12, 1.2, 12]);
  lamp(level, [24.4, 2, -60.2], [19.3, -60.4], [12, 1.5]);
  sweeper(scene, [19.3, 2, -65]);
  spark(level, [24.2, 2.7, -69.8]);
  spark(level, [14.4, 2.7, -69.8]);

  // ---- 7. Thrown up to the high road ----
  launcher(scene, [14.6, 2, -65], new Vec3(2, 8.5, -65));
  spark(level, [8.2, 11.4, -65]);
  slab(scene, [2, 8, -65], [8, 1.2, 8]);
  lamp(level, [-1.2, 8, -61.8], [2, -67.6], [8, 1.6]);

  // ---- 8. Hop between broken columns ----
  [[2, 8.2, -72.4], [1.2, 8.9, -77], [2.8, 9.5, -81.6]].forEach(([x, y, z], i) => {
    slab(scene, [x, y, z], [2.8, 1, 2.8], { pier: 1.6 });
    spark(level, [x, y + (i === 1 ? 2.2 : 0.7), z]);
  });

  // ---- 9. The gate ----
  slab(scene, [2, 10, -92], [14, 1.4, 16]);
  lamp(level, [-3.6, 10, -86.2], [2, -86], [14, 1.6]);
  gate(level, [2, 10, -96]);

  backdrop(scene);
  return level;
}

// ---- Pieces ----

/** `top` is the middle of the walkable surface. A pier runs from the slab down into the mist. */
function slab(scene, [x, y, z], [w, h, d], { pier = 0.62 } = {}) {
  scene.create({
    name: 'Slab', position: [x, y - h / 2, z],
    components: [
      new MeshRenderer({ geometry: meshes.slab(w, h, d), material: M.paving }),
      new RigidBody({ type: 'static', shape: Shapes.box([w, h, d], SCENERY) }),
    ],
  });
  const pw = pier > 1 ? pier : Math.max(1, w * pier), pd = pier > 1 ? pier : Math.max(1, Math.min(d * pier, w * 1.2));
  const count = d / w > 3 ? 2 : 1;
  for (let i = 0; i < count; i++) {
    const oz = count === 1 ? 0 : (i - 0.5) * d * 0.55;
    scene.create({ position: [x, y - h - PIER_DEPTH / 2, z + oz], components: [new MeshRenderer({ geometry: meshes.slab(pw, PIER_DEPTH, pd, 0.1), material: M.pier })] });
    scene.create({ position: [x, y - h - 0.35, z + oz], components: [new MeshRenderer({ geometry: meshes.slab(pw + 0.7, 0.7, pd + 0.7, 0.1), material: M.pier })] });
  }
}

function ramp(scene, from, to, width) {
  const a = Vec3.from(from), b = Vec3.from(to), dir = b.clone().sub(a), length = dir.length(), thickness = 0.8;
  const rotation = new Quat().setLookDirection(dir);
  const position = a.lerp(b, 0.5).add(new Vec3(0, -thickness / 2, 0).applyQuat(rotation));
  scene.create({
    name: 'Ramp', position, rotation,
    components: [
      new MeshRenderer({ geometry: meshes.slab(width, thickness, length + 0.1, 0.05), material: M.paving }),
      new RigidBody({ type: 'static', shape: Shapes.box([width, thickness, length + 0.1], SCENERY) }),
    ],
  });
}

function crate(scene, position) {
  scene.create({
    name: 'Crate', position, tags: ['wood'],
    components: [
      new MeshRenderer({ geometry: meshes.slab(1, 1, 1, 0.04), material: M.crate }),
      new RigidBody({ shape: Shapes.box([1, 1, 1], { friction: 0.45 }), mass: 0.6 }),
    ],
  });
}

class Shuttle extends Component {
  onStart() { this.time = 0; }
  onFixedUpdate(dt) {
    this.time += dt;
    // Flattening the cosine makes it wait a moment at each end.
    const wave = Math.max(-1, Math.min(1, -1.25 * Math.cos((this.time / this.period) * Math.PI * 2)));
    this.entity.position.lerpVectors(this.from, this.to, 0.5 + 0.5 * Math.sin((wave * Math.PI) / 2));
  }
}

function platform(scene, from, to, size, period) {
  const lift = new Vec3(0, -size[1] / 2, 0);
  scene.create({
    name: 'Ferry', position: Vec3.from(from).add(lift),
    components: [
      new MeshRenderer({ geometry: meshes.slab(...size), material: M.movingPaving }),
      new RigidBody({ type: 'kinematic', shape: Shapes.box(size, { friction: 1 }) }),
      new Shuttle({ from: Vec3.from(from).add(lift), to: Vec3.from(to).add(lift), period }),
    ],
  });
}

function bridge(scene, from, to, count, width, sag = 0.7) {
  const a = Vec3.from(from), b = Vec3.from(to), { physics } = scene, thickness = 0.16;
  // Hanging the seams along a curve gives the bridge the slack it needs; a straight one would be strung tight.
  const seamAt = (i) => {
    const t = i / count, p = new Vec3().lerpVectors(a, b, t);
    p.y -= thickness / 2 + sag * 4 * t * (1 - t);
    return p;
  };
  let previous = null;
  for (let i = 0; i <= count; i++) {
    const seam = seamAt(i);
    let body = null;
    if (i < count) {
      const along = seamAt(i + 1).sub(seam), length = along.length();
      const plank = scene.create({
        name: 'Plank', position: seam.clone().addScaled(along, 0.5), rotation: new Quat().setLookDirection(along), tags: ['wood'],
        components: [
          new MeshRenderer({ geometry: meshes.slab(width, thickness, length - 0.08, 0.03), material: M.plank }),
          new RigidBody({ shape: Shapes.box([width, thickness, length - 0.04], { friction: 0.9 }), mass: 3, linearDamping: 0.4, angularDamping: 1.2 }),
        ],
      });
      body = plank.get(RigidBody).body;
    }
    // Two pins per seam, one near each side, act as a hinge. The outer seams are pinned to the world.
    for (const side of [-1, 1]) {
      const anchor = seam.clone().add({ x: side * width * 0.42, y: 0, z: 0 });
      if (body) physics.addJoint(new PointJoint({ bodyA: body, bodyB: previous, anchor }));
      else physics.addJoint(new PointJoint({ bodyA: previous, anchor }));
    }
    previous = body;
  }
  for (const end of [a, b]) {
    for (const side of [-1, 1]) post(scene, [end.x + side * (width / 2 + 0.35), end.y, end.z + Math.sign(a.z - b.z) * (end === a ? 0.4 : -0.4)]);
  }
}

function post(scene, [x, y, z]) {
  scene.create({
    position: [x, y + 0.6, z],
    components: [
      new MeshRenderer({ geometry: meshes.column(0.1, 0.13, 1.2), material: M.bronze }),
      new RigidBody({ type: 'static', shape: Shapes.capsule(0.13, 1.3) }),
    ],
  });
}

class Spin extends Component {
  onFixedUpdate(dt) { this.entity.rotation.premultiply(turn.setAxisAngle(UP, this.speed * dt)); }
}
const UP = new Vec3(0, 1, 0);
const turn = new Quat();

function sweeper(scene, [x, y, z]) {
  const reach = 5.2, arm = [reach * 2, 0.5, 0.45];
  const hub = scene.create({
    name: 'Sweeper', position: [x, y + 0.45, z],
    components: [
      new MeshRenderer({ geometry: meshes.slab(...arm, 0.1), material: M.bronze }),
      new RigidBody({ type: 'kinematic', shapes: [Shapes.box(arm, { friction: 0.2 }), Shapes.capsule(0.55, 1.6)] }),
      new Spin({ speed: 0.95 }),
    ],
  });
  scene.create({ parent: hub, position: [0, 0.1, 0], components: [new MeshRenderer({ geometry: meshes.column(0.45, 0.6, 1.1), material: M.bronze })] });
}

class Launch extends Component {
  onTriggerEnter({ other }) {
    if (!other?.tags.has('player')) return;
    const { body } = other.get(RigidBody), g = -this.scene.physics.gravity.y;
    // Pick a peak above the target, then solve for the speed that gets there.
    const rise = this.target.y + 2.6 - body.position.y, up = Math.sqrt(2 * g * rise);
    const time = up / g + Math.sqrt((2 * 2.6) / g);
    body.wake();
    body.velocity.set((this.target.x - body.position.x) / time, up, (this.target.z - body.position.z) / time);
    this.entity.scene.tween(0.4, (t) => { this.entity.scale.y = 1 + 1.5 * Math.sin(t * Math.PI); });
    this.engine?.audio.tone({ type: 'triangle', frequency: 140, to: 620, duration: 0.35, volume: 0.35 });
    this.entity.get(ParticleEmitter).burst(30);
  }
}

function launcher(scene, [x, y, z], target) {
  scene.create({
    name: 'Launcher', position: [x, y + 0.04, z],
    components: [
      new MeshRenderer({ geometry: meshes.column(1.1, 1.2, 0.14), material: M.bounce }),
      new RigidBody({ type: 'static', shape: Shapes.box([1.7, 0.8, 1.7], { isTrigger: true }) }),
      new ParticleEmitter({ rate: 0, max: 60, speed: [3, 7], spread: 0.25, life: [0.4, 0.8], size: [0.08, 0.2], gravity: [0, -6, 0], startColor: '#ff7a3a', intensity: 5 }),
      new Launch({ target }),
    ],
  });
}

class Bob extends Component {
  onUpdate(dt) {
    this.age = (this.age ?? this.entity.position.x + this.entity.position.z) + dt;
    this.entity.rotation.setEuler(0.4, this.age * 2, 0);
    this.home ??= this.entity.position.y;
    this.entity.position.y = this.home + Math.sin(this.age * 2.2) * 0.08;
  }
}

class Spark extends Component {
  onTriggerEnter({ other }) {
    if (this.taken || !other?.tags.has('player')) return;
    this.taken = true;
    const { level, entity } = this;
    level.sparks++;
    level.events.onSpark?.(level.sparks, level.sparkTotal);
    // Each spark in a run rings one step higher.
    const note = 523 * 2 ** ([0, 2, 4, 7, 9][level.sparks % 5] / 12);
    this.engine?.audio.tone({ type: 'triangle', frequency: note, duration: 0.25, volume: 0.16 });
    this.engine?.audio.tone({ type: 'sine', frequency: note * 2, duration: 0.4, volume: 0.1, delay: 0.05 });
    entity.get(ParticleEmitter).burst(16);
    entity.remove(entity.get(MeshRenderer));
    this.scene.after(1, () => entity.destroy());
  }
}

function spark(level, position) {
  level.sparkTotal++;
  level.scene.create({
    name: 'Spark', position,
    components: [
      new MeshRenderer({ geometry: meshes.spark(), material: M.spark, castShadow: false }),
      new RigidBody({ type: 'kinematic', shape: Shapes.sphere(0.45, { isTrigger: true }) }),
      new ParticleEmitter({ rate: 0, max: 20, speed: [1.5, 4], spread: 1, life: [0.3, 0.6], size: [0.06, 0.16], drag: 3, startColor: '#ffb45e', endColor: '#ff5a1f', intensity: 6 }),
      new Bob(),
      new Spark({ level }),
    ],
  });
}

class Lamp extends Component {
  lit = false;

  onTriggerEnter({ other }) {
    if (this.lit || !other?.tags.has('player')) return;
    this.lit = true;
    const { level } = this, { scene, engine } = this;
    level.checkpoint = this.spawn;
    scene.tween(0.9, (t) => {
      this.glass.emissiveIntensity = 7 * t;
      this.light.intensity = 34 * t;
    }, { ease: Ease.outBack });
    this.embers.rate = 9;
    this.embers.burst(24);
    [392, 523.3, 659.3].forEach((f, i) => engine?.audio.tone({ type: 'triangle', frequency: f, duration: 0.9, volume: 0.16, delay: i * 0.08 }));
    level.events.onLamp?.(level.lamps.filter((l) => l.lit).length, level.lamps.length);
  }
}

/** A lamp at `base`, lit by crossing a strip of ground: every lamp is on the way, and doubles as a checkpoint. */
function lamp(level, [x, y, z], [stripX, stripZ], [stripW, stripD]) {
  const { scene } = level, glass = makeGlass();
  const root = scene.create({
    name: 'Lamp', position: [x, y, z],
    components: [new RigidBody({ type: 'static', shape: Shapes.capsule(0.2, 3, { offset: [0, 1.4, 0], layer: 1 }) })],
  });
  scene.create({ parent: root, position: [0, 0.15, 0], components: [new MeshRenderer({ geometry: meshes.column(0.26, 0.4, 0.3), material: M.bronze })] });
  scene.create({ parent: root, position: [0, 1.4, 0], components: [new MeshRenderer({ geometry: meshes.column(0.07, 0.12, 2.4), material: M.bronze })] });
  scene.create({ parent: root, position: [0, 2.62, 0], components: [new MeshRenderer({ geometry: meshes.column(0.24, 0.1, 0.14), material: M.bronze })] });
  scene.create({ parent: root, position: [0, 3.34, 0], components: [new MeshRenderer({ geometry: meshes.column(0.03, 0.3, 0.18), material: M.bronze })] });
  const light = new Light({ type: 'point', color: '#ff9a4a', intensity: 0, range: 15 });
  const embers = new ParticleEmitter({ rate: 0, max: 80, speed: [0.3, 1.1], spread: 0.45, radius: 0.25, life: [1, 2.2], size: [0.03, 0.08], gravity: [0, 0.5, 0], startColor: '#ffc070', endColor: '#ff4a10', intensity: 7 });
  scene.create({ parent: root, position: [0, 2.97, 0], components: [new MeshRenderer({ geometry: meshes.globe(0.3), material: glass, castShadow: false }), light, embers] });

  const component = new Lamp({ level, glass, light, embers, spawn: new Vec3(stripX, y + BALL_RADIUS + 0.05, stripZ) });
  scene.create({
    name: 'Lamp strip', position: [stripX, y + 1.5, stripZ],
    components: [new RigidBody({ type: 'static', shape: Shapes.box([stripW, 3, stripD], { isTrigger: true }) }), component],
  });
  level.lamps.push(component);
}

class Gate extends Component {
  onUpdate() {
    if (this.open || !this.level.lamps.every((l) => l.lit)) return;
    this.open = true;
    const from = this.bars.position.y;
    this.scene.after(0.7, () => {
      this.engine?.audio.noise({ frequency: 180, to: 90, duration: 1.6, attack: 0.2, volume: 0.4 });
      this.scene.tween(1.6, (t) => {
        this.bars.position.y = from - 4.3 * t;
        this.veil.uniforms.uOpen = t;
        this.light.intensity = 40 * t;
      }, { ease: Ease.inOutCubic });
    });
  }

  onTriggerEnter({ other }) {
    const { level } = this;
    if (!other?.tags.has('player') || level.won) return;
    const dark = level.lamps.filter((l) => !l.lit).length;
    if (dark) { level.events.onLocked?.(dark); return; }
    level.won = true;
    other.get(Player).frozen = true;
    [523.3, 659.3, 784, 1046.5].forEach((f, i) => this.engine?.audio.tone({ type: 'triangle', frequency: f, duration: 1.4, volume: 0.18, delay: i * 0.12 }));
    level.events.onWin?.();
  }
}

function gate(level, [x, y, z]) {
  const { scene } = level, veil = M.veil;
  veil.uniforms.uOpen = 0;
  const pillar = (px) => scene.create({
    position: [px, y + 2.6, z],
    components: [new MeshRenderer({ geometry: meshes.slab(1.3, 5.2, 1.5), material: M.paving }), new RigidBody({ type: 'static', shape: Shapes.box([1.3, 5.2, 1.5], SCENERY) })],
  });
  pillar(x - 2.4);
  pillar(x + 2.4);
  scene.create({ position: [x, y + 5.6, z], components: [new MeshRenderer({ geometry: meshes.slab(7.2, 0.9, 1.9), material: M.paving })] });
  scene.create({ position: [x, y + 6.3, z], components: [new MeshRenderer({ geometry: meshes.slab(5, 0.6, 1.5), material: M.paving })] });
  // Low walls on both sides, so the gate can't be rolled around.
  for (const side of [-1, 1]) {
    scene.create({
      position: [x + side * 5, y + 0.9, z],
      components: [new MeshRenderer({ geometry: meshes.slab(4, 1.8, 0.8), material: M.paving }), new RigidBody({ type: 'static', shape: Shapes.box([4, 8, 0.8], { layer: 1 }) })],
    });
  }

  const bars = scene.create({
    name: 'Bars', position: [x, y + 2.1, z],
    components: [new RigidBody({ type: 'kinematic', shape: Shapes.box([3.5, 4.2, 0.3]) })],
  });
  for (let i = 0; i < 6; i++) scene.create({ parent: bars, position: [(i - 2.5) * 0.6, 0, 0], components: [new MeshRenderer({ geometry: meshes.column(0.07, 0.07, 4.2), material: M.bars })] });
  for (const h of [-1.2, 1.2]) scene.create({ parent: bars, position: [0, h, 0], components: [new MeshRenderer({ geometry: meshes.slab(3.5, 0.14, 0.14, 0.03), material: M.bars })] });

  const light = new Light({ type: 'point', color: '#ffae5e', intensity: 0, range: 14 });
  scene.create({ position: [x, y + 2.6, z - 0.4], components: [new MeshRenderer({ geometry: meshes.veil(3.5, 5.2), material: veil, castShadow: false }), light] });
  // Reaches a little in front of the bars, so touching the closed gate can explain what is missing.
  scene.create({
    name: 'Gate', position: [x, y + 1.5, z],
    components: [new RigidBody({ type: 'static', shape: Shapes.box([3.4, 3, 1.4], { isTrigger: true }) }), new Gate({ level, bars, veil, light })],
  });
}

class Respawn extends Component {
  onFixedUpdate() {
    const { level, entity } = this;
    if (entity.position.y > level.checkpoint.y - 11) return;
    const rb = entity.get(RigidBody);
    rb.velocity.set(0, 0, 0);
    rb.angularVelocity.set(0, 0, 0);
    rb.teleport(level.checkpoint);
    this.engine?.audio.tone({ type: 'sine', frequency: 330, to: 110, duration: 0.45, volume: 0.25 });
    level.events.onFall?.();
  }
}

/** Ruined columns out in the mist, kept clear of the path. */
function backdrop(scene) {
  const random = new Random(23);
  const path = [[0, -20], [0, -41], [19, -41], [19, -65], [2, -65], [2, -92]];
  let placed = 0;
  while (placed < 90) {
    const x = random.range(-85, 105), z = random.range(-165, 55);
    const clear = Math.min(...path.map(([px, pz]) => Math.hypot(px - x, pz - z)), Math.hypot(x, z));
    if (clear < 21) continue;
    placed++;
    const top = random.range(-7, 6) + clear * 0.05, wide = random.pick([1.6, 2.2, 3]);
    scene.create({ position: [x, top - 25, z], rotation: [0, random.range(0, 90), 0], components: [new MeshRenderer({ geometry: meshes.slab(wide, 50, wide), material: M.distant })] });
    if (random.next() < 0.6) scene.create({ position: [x, top + 0.3, z], rotation: [0, random.range(0, 90), 0], components: [new MeshRenderer({ geometry: meshes.slab(wide + 1, 0.8, wide + 1), material: M.distant })] });
  }
}
