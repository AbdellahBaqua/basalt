import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from '../src/core/scene.js';
import { Component } from '../src/core/component.js';
import { Mat4 } from '../src/math/mat4.js';
import { Vec3 } from '../src/math/vec3.js';
import { RigidBody, Shapes } from '../src/physics/rigidbody.js';
import { CharacterController } from '../src/physics/character.js';

const near = (a, b, eps, what = 'value') => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} is not within ${eps} of ${b}`);
const play = (scene, seconds, fps = 60) => { for (let i = 0; i < Math.round(seconds * fps); i++) scene.advance(1 / fps); };
const floor = (scene, options) => scene.create({ name: 'Floor', position: [0, -0.5, 0], components: [new RigidBody({ type: 'static', shape: Shapes.box([60, 1, 60]) })], ...options });

class Recorder extends Component {
  log = [];
  speed = 1;
  onStart() { this.log.push('start'); }
  onFixedUpdate() { this.log.push('fixed'); }
  onUpdate() { this.log.push('update'); }
  onLateUpdate() { this.log.push('late'); }
  onDetach() { this.log.push('detach'); }
  onCollisionEnter(hit) { this.log.push('enter'); this.hit = hit; }
  onCollisionExit() { this.log.push('exit'); }
  onTriggerEnter({ other }) { this.log.push(`trigger ${other.name}`); }
  onTriggerExit() { this.log.push('trigger exit'); }
}

test('hooks run in order, and start runs once', () => {
  const scene = new Scene();
  const r = new Recorder();
  scene.create({ components: [r] });
  play(scene, 2 / 60);
  assert.deepEqual(r.log, ['start', 'fixed', 'update', 'late', 'fixed', 'update', 'late']);
});

test('props win over the defaults declared on a component class', () => {
  const scene = new Scene();
  const r = new Recorder({ speed: 9 });
  scene.create({ components: [r] });
  assert.equal(r.speed, 9);
});

test('children inherit transforms, and inactive parents hide and pause them', () => {
  const scene = new Scene();
  const parent = scene.create({ position: [10, 0, 0], rotation: [0, 90, 0], scale: 2 });
  const r = new Recorder();
  const child = scene.create({ parent, position: [1, 0, 0], components: [r] });
  const w = child.getWorldPosition();
  near(w.x, 10, 1e-5); near(w.z, -2, 1e-5);
  parent.active = false;
  play(scene, 0.1);
  assert.equal(child.visible, false);
  assert.deepEqual(r.log, ['start']);
});

test('setWorldPose under a rotated, scaled parent round-trips', () => {
  const scene = new Scene();
  const parent = scene.create({ position: [3, 1, 2], rotation: [20, 60, 10], scale: 3 });
  const child = scene.create({ parent });
  const p = new Vec3(-4, 5, 6);
  child.setWorldPose(p, child.getWorldRotation());
  const w = child.getWorldPosition();
  near(w.distanceTo(p), 0, 1e-4);
});

test('an entity cannot become its own ancestor', () => {
  const scene = new Scene();
  const a = scene.create(), b = scene.create({ parent: a });
  assert.throws(() => a.setParent(b), /descendant/);
});

test('destroying an entity detaches its whole subtree and frees its bodies', () => {
  const scene = new Scene();
  const parent = scene.create();
  const r = new Recorder();
  scene.create({ parent, components: [r, new RigidBody({ shape: Shapes.sphere(1) })] });
  play(scene, 0.05);
  assert.equal(scene.physics.bodies.length, 1);
  parent.destroy();
  play(scene, 0.05);
  assert.equal(scene.physics.bodies.length, 0);
  assert.equal(scene.query(Recorder).size, 0);
  assert.equal(scene.roots.length, 0);
  assert.equal(r.log.at(-1), 'detach');
});

test('query finds components by their base class', () => {
  class Special extends Recorder {}
  const scene = new Scene();
  scene.create({ components: [new Special()] });
  assert.equal(scene.query(Recorder).size, 1);
});

test('collision events report the other entity, a normal toward the receiver, and the exit', () => {
  const scene = new Scene();
  const ground = floor(scene);
  const r = new Recorder();
  const e = scene.create({ position: [0, 3, 0], components: [r, new RigidBody({ shape: Shapes.sphere(0.5) })] });
  play(scene, 2);
  assert.equal(r.log.filter((l) => l === 'enter').length, 1);
  assert.equal(r.hit.other, ground);
  near(r.hit.normal.y, 1, 1e-6);
  near(r.hit.speed, Math.sqrt(2 * 9.81 * 2.5), 0.3, 'impact speed');
  e.position.y = 10;
  play(scene, 0.1);
  assert.equal(r.log.filter((l) => l === 'exit').length, 1);
});

test('triggers report overlaps without blocking, and exit when the other side is destroyed', () => {
  const scene = new Scene({ gravity: [0, 0, 0] });
  const r = new Recorder();
  scene.create({ name: 'Zone', components: [r, new RigidBody({ type: 'static', shape: Shapes.box([2, 2, 2], { isTrigger: true }) })] });
  const visitor = scene.create({ name: 'Visitor', position: [-3, 0, 0], components: [new RigidBody({ shape: Shapes.sphere(0.5), velocity: [2, 0, 0], linearDamping: 0 })] });
  play(scene, 1.5);
  near(visitor.position.x, 0, 0.05, 'should not be slowed');
  assert.ok(r.log.includes('trigger Visitor'));
  assert.ok(!r.log.includes('trigger exit'));
  visitor.destroy();
  play(scene, 0.1);
  assert.equal(r.log.filter((l) => l === 'trigger exit').length, 1);
});

test('the simulation gives the same result at different frame rates', () => {
  const heights = [30, 60, 144].map((fps) => {
    const scene = new Scene();
    const e = scene.create({ position: [0, 50, 0], components: [new RigidBody({ shape: Shapes.sphere(0.5) })] });
    play(scene, 2, fps);
    return e.position.y;
  });
  near(heights[0], heights[1], 1e-6);
  near(heights[2], heights[1], 1e-6);
});

test('rendered motion is smooth when frames are faster than physics', () => {
  const scene = new Scene({ gravity: [0, 0, 0] });
  const e = scene.create({ components: [new RigidBody({ shape: Shapes.sphere(0.5), velocity: [6, 0, 0], linearDamping: 0 })] });
  play(scene, 0.5, 240);
  let last = e.position.x;
  for (let i = 0; i < 40; i++) {
    scene.advance(1 / 240);
    near(e.position.x - last, 6 / 240, 1e-6, 'distance per frame');
    last = e.position.x;
  }
});

test('moving a kinematic entity from a per-frame script reaches its target', () => {
  for (const fps of [30, 60, 144]) {
    const scene = new Scene();
    const gate = scene.create({ components: [new RigidBody({ type: 'kinematic', shape: Shapes.box([1, 1, 1]) })] });
    scene.tween(0.5, (t) => { gate.position.y = 3 * t; });
    play(scene, 1, fps);
    near(gate.position.y, 3, 1e-6, `at ${fps} fps`);
    near(gate.get(RigidBody).body.position.y, 3, 1e-6);
  }
});

test('timers and tweens run once and can be cancelled', () => {
  const scene = new Scene();
  let fired = 0, last = -1;
  scene.after(0.2, () => fired++);
  const cancel = scene.after(0.1, () => { fired += 100; });
  scene.tween(0.3, (p) => { last = p; }, { onDone: () => { fired += 10; } });
  cancel();
  play(scene, 1);
  assert.equal(fired, 11);
  assert.equal(last, 1);
});

test('a long stall is dropped instead of causing a burst of catch-up steps', () => {
  const scene = new Scene();
  const r = new Recorder();
  scene.create({ components: [r] });
  scene.advance(10);
  assert.equal(r.log.filter((l) => l === 'fixed').length, scene.maxSubSteps);
});

test('the character walks at its set speed, jumps to its set height, and stops', () => {
  const scene = new Scene();
  floor(scene);
  const c = new CharacterController();
  const e = scene.create({ position: [0, 0.9, 0], components: [c] });
  play(scene, 0.5);
  assert.ok(c.grounded);
  c.move.set(1, 0, 0);
  play(scene, 1);
  near(c.body.velocity.x, 5, 0.05, 'walking speed');
  c.move.set(0, 0, 0);
  play(scene, 0.5);
  near(c.body.velocity.x, 0, 0.01, 'stopping');
  c.jump();
  let top = 0;
  for (let i = 0; i < 60; i++) { scene.advance(1 / 60); top = Math.max(top, e.position.y); }
  near(top - 0.9, 1.1, 0.08, 'jump height');
  assert.ok(c.grounded, 'should have landed');
});

test('the character stands still on a walkable slope, and rides a moving platform', () => {
  const scene = new Scene();
  scene.create({ rotation: [0, 0, 30], components: [new RigidBody({ type: 'static', shape: Shapes.box([40, 1, 10]) })] });
  const a = scene.create({ position: [0, 1.8, 0], components: [new CharacterController()] });
  play(scene, 0.5);
  const x = a.position.x;
  play(scene, 2);
  near(a.position.x, x, 0.02, 'drift on the slope');

  class Slide extends Component { onFixedUpdate(dt) { this.entity.position.x += 2 * dt; } }
  const platform = scene.create({ position: [100, 0, 0], components: [new RigidBody({ type: 'kinematic', shape: Shapes.box([4, 1, 4]) }), new Slide()] });
  const rider = scene.create({ position: [100, 1.4, 0], components: [new CharacterController()] });
  play(scene, 3);
  assert.ok(platform.position.x > 105);
  near(rider.position.x, platform.position.x, 0.2, 'rider');
});

test('things held in front of the camera keep their exact place far from the origin', () => {
  const scene = new Scene(), eyes = scene.create({ position: [1234.567, -100000.123, -400000.789], rotation: [-12, 40, 3] });
  const hand = scene.create({ parent: eyes, position: [0.2, -0.15, -0.4] });
  const local = new Vec3(0.02, 0.03, -0.05), seen = local.clone().applyMat4(hand.refreshWorldMatrix()).applyMat4(new Mat4().invertFrom(eyes.refreshWorldMatrix()));
  assert.ok(seen.distanceTo(new Vec3(0.22, -0.12, -0.45)) < 1e-6, `${seen.x}, ${seen.y}, ${seen.z}`);
});
