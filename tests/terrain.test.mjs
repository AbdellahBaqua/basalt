import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3, PhysicsWorld, Body, Shapes } from '../src/index.js';

const DT = 1 / 60;
const near = (a, b, eps, what = 'value') => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} is not within ${eps} of ${b}`);
const hills = (x, z) => 6 * Math.sin(x * 0.05) * Math.cos(z * 0.04);

function world(height, options = {}) {
  const w = new PhysicsWorld();
  w.addBody(new Body({ type: 'static', shapes: [Shapes.terrain(height, { friction: 0.8, ...options })] }));
  return w;
}

test('balls, boxes and capsules come to rest on terrain, far from the origin too', () => {
  for (const at of [0, 50000]) {
    const w = world(() => 3, { maxHeight: 3 });
    const ball = w.addBody(new Body({ position: [at, 6, 0], shapes: [Shapes.sphere(0.5)] }));
    const box = w.addBody(new Body({ position: [at + 4, 6, 0], rotation: [20, 10, 30], shapes: [Shapes.box([1, 1, 1])] }));
    const capsule = w.addBody(new Body({ position: [at + 8, 6, 0], shapes: [Shapes.capsule(0.3, 1.6)], fixedRotation: true }));
    for (let i = 0; i < 360; i++) w.step(DT);
    near(ball.position.y, 3.5, 0.01, 'ball');
    near(box.position.y, 3.5, 0.01, 'box');
    near(capsule.position.y, 3.8, 0.01, 'capsule');
    assert.ok(ball.sleeping && box.sleeping && capsule.sleeping, 'everything should be asleep');
  }
});

test('a fast fall lands on the surface instead of sinking into it', () => {
  const w = world(hills);
  const ball = w.addBody(new Body({ position: [10, 90, 5], velocity: [0, -40, 0], shapes: [Shapes.sphere(0.3)] }));
  let deepest = 0;
  for (let i = 0; i < 240; i++) {
    w.step(DT);
    deepest = Math.min(deepest, ball.position.y - 0.3 - hills(ball.position.x, ball.position.z));
  }
  assert.ok(deepest > -0.06, `sank ${-deepest} m`);
});

test('a frictionless body speeds up downhill as energy conservation says', () => {
  const slope = Math.tan((20 * Math.PI) / 180);
  const w = world((x) => -x * slope, { friction: 0 });
  const b = w.addBody(new Body({ position: [0, 0.55, 0], shapes: [Shapes.sphere(0.5, { friction: 0 })], linearDamping: 0 }));
  for (let i = 0; i < 180; i++) w.step(DT);
  near(b.velocity.length(), 9.81 * Math.sin((20 * Math.PI) / 180) * 3, 0.15, 'speed after 3 s');
});

test('rays hit the ground where it is, and miss when they point away', () => {
  const w = world(hills, { maxHeight: 6, maxSlope: 0.6 });
  for (let i = 0; i < 40; i++) {
    const a = i * 0.7, from = new Vec3(i * 9, 12, i * -5), dir = new Vec3(Math.cos(a), -0.15 - (i % 5) * 0.2, Math.sin(a)).normalize();
    const hit = w.raycast(from, dir, 500);
    assert.ok(hit, `ray ${i} found nothing`);
    near(hit.point.y, hills(hit.point.x, hit.point.z), 0.01, `ray ${i}`);
    // Nothing along the way was skipped.
    for (let t = 0; t < hit.distance - 0.1; t += 0.25) {
      assert.ok(from.y + dir.y * t > hills(from.x + dir.x * t, from.z + dir.z * t), `ray ${i} went through a hill`);
    }
  }
  assert.equal(w.raycast(new Vec3(0, 12, 0), new Vec3(0.3, 1, 0)), null);
  assert.equal(w.raycast(new Vec3(0, 40, 0), new Vec3(0, -1, 0), 10), null);
});
