import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from '../src/math/vec3.js';
import { Quat } from '../src/math/quat.js';
import { PhysicsWorld } from '../src/physics/world.js';
import { Body } from '../src/physics/body.js';
import { BoxShape, SphereShape, CapsuleShape } from '../src/physics/shapes.js';
import { PointJoint, HingeJoint, DistanceJoint } from '../src/physics/joints.js';

const DT = 1 / 60;
const near = (a, b, eps, what = 'value') => assert.ok(Math.abs(a - b) <= eps, `${what}: ${a} is not within ${eps} of ${b}`);
const run = (world, seconds, each) => { for (let i = 0; i < Math.round(seconds / DT); i++) { each?.(i); world.step(DT); } };
const box = (size, o) => new BoxShape({ size, ...o });
const ball = (radius, o) => new SphereShape({ radius, ...o });

function withFloor(options) {
  const world = new PhysicsWorld(options);
  world.addBody(new Body({ type: 'static', position: [0, -0.5, 0], shapes: [box([100, 1, 100])] }));
  return world;
}

test('free fall matches the equation of motion', () => {
  const world = new PhysicsWorld();
  const b = world.addBody(new Body({ shapes: [ball(0.5)], linearDamping: 0 }));
  run(world, 1);
  near(b.velocity.y, -9.81, 1e-9);
  near(b.position.y, -4.905, 0.1);
});

for (const [name, shape, rest] of [
  ['sphere', () => ball(0.5), 0.5],
  ['box', () => box([1, 1, 1]), 0.5],
  ['upright capsule', () => new CapsuleShape({ radius: 0.3, height: 1.6 }), 0.8],
]) {
  test(`a dropped ${name} comes to rest on the floor and falls asleep`, () => {
    const world = withFloor();
    const b = world.addBody(new Body({ position: [0, 2, 0], shapes: [shape()], fixedRotation: name.includes('capsule') }));
    run(world, 4);
    near(b.position.y, rest, 0.01, 'height');
    assert.ok(b.sleeping, 'should be asleep');
  });
}

test('a tilted box settles flat without sinking or jittering', () => {
  const world = withFloor();
  const b = world.addBody(new Body({ position: [0, 3, 0], rotation: [35, 20, 50], shapes: [box([1, 1, 1])] }));
  run(world, 6);
  near(b.position.y, 0.5, 0.01, 'height');
  // It may land on any face, at any heading, so one of its own axes must end up vertical.
  const vertical = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((a) => Math.abs(Vec3.from(a).applyQuat(b.rotation).y));
  near(Math.max(...vertical), 1, 1e-3, 'alignment');
  assert.ok(b.sleeping);
});

test('a stack of ten boxes stays standing', () => {
  const world = withFloor();
  const stack = Array.from({ length: 10 }, (_, i) => world.addBody(new Body({ position: [0, 0.5 + i * 1.001, 0], shapes: [box([1, 1, 1])] })));
  run(world, 10);
  stack.forEach((b, i) => {
    near(b.position.y, 0.5 + i, 0.05, `height of box ${i}`);
    near(Math.hypot(b.position.x, b.position.z), 0, 0.03, `drift of box ${i}`);
  });
  assert.ok(stack.every((b) => b.sleeping), 'the stack should be asleep');
});

test('removing the bottom of a sleeping stack wakes what was resting on it', () => {
  const world = withFloor();
  const [a, b] = [0.5, 1.5].map((y) => world.addBody(new Body({ position: [0, y, 0], shapes: [box([1, 1, 1])] })));
  run(world, 3);
  assert.ok(b.sleeping);
  world.removeBody(a);
  run(world, 3);
  near(b.position.y, 0.5, 0.01);
});

test('friction holds a box on a gentle slope and lets it slide on a steep one', () => {
  for (const [angle, slides] of [[20, false], [45, true]]) {
    const world = new PhysicsWorld();
    const rotation = Quat.from([0, 0, angle]);
    world.addBody(new Body({ type: 'static', rotation, shapes: [box([40, 1, 10], { friction: 0.6 })] }));
    const start = new Vec3(0, 1.001, 0).applyQuat(rotation);
    const b = world.addBody(new Body({ position: start, rotation, shapes: [box([1, 1, 1], { friction: 0.6 })] }));
    run(world, 2);
    const moved = b.position.distanceTo(start);
    if (slides) assert.ok(moved > 3, `should slide, moved ${moved}`);
    else assert.ok(moved < 0.05, `should hold, moved ${moved}`);
  }
});

test('a sphere rolls down a slope at 5/7 of the frictionless acceleration', () => {
  const world = new PhysicsWorld();
  const rotation = Quat.from([0, 0, -20]);
  world.addBody(new Body({ type: 'static', rotation, shapes: [box([200, 1, 10], { friction: 1 })] }));
  const b = world.addBody(new Body({
    position: new Vec3(0, 1, 0).applyQuat(rotation), shapes: [ball(0.5, { friction: 1 })], linearDamping: 0, angularDamping: 0,
  }));
  run(world, 2);
  near(b.velocity.length(), (5 / 7) * 9.81 * Math.sin((20 * Math.PI) / 180) * 2, 0.1, 'speed');
});

test('restitution controls the height of a bounce', () => {
  const world = withFloor();
  const b = world.addBody(new Body({ position: [0, 4.5, 0], shapes: [ball(0.5, { restitution: 0.8 })], linearDamping: 0 }));
  let bounced = false, peak = 0;
  run(world, 2, () => {
    if (b.velocity.y > 0) bounced = true;
    if (bounced) peak = Math.max(peak, b.position.y);
  });
  near(peak - 0.5, 4 * 0.8 ** 2, 0.25, 'bounce height');
});

test('collisions conserve momentum, and a perfectly elastic one conserves energy', () => {
  const world = new PhysicsWorld({ gravity: [0, 0, 0] });
  const make = (x, v, mass) => world.addBody(new Body({
    position: [x, 0, 0], velocity: [v, 0, 0], mass, linearDamping: 0, shapes: [ball(0.5, { restitution: 1, friction: 0 })],
  }));
  const a = make(-3, 4, 2), b = make(3, -1, 1);
  run(world, 3);
  near(2 * a.velocity.x + b.velocity.x, 7, 1e-6, 'momentum');
  near(a.velocity.x ** 2 + 0.5 * b.velocity.x ** 2, 16.5, 1e-6, 'energy');
});

test('a fast body with continuous collision does not pass through a thin wall', () => {
  for (const continuous of [true, false]) {
    const world = new PhysicsWorld({ gravity: [0, 0, 0] });
    world.addBody(new Body({ type: 'static', position: [10, 0, 0], shapes: [box([0.1, 10, 10])] }));
    const b = world.addBody(new Body({ velocity: [200, 0, 0], shapes: [ball(0.2)], linearDamping: 0, continuous }));
    run(world, 0.5);
    if (continuous) assert.ok(b.position.x < 10, `went through to ${b.position.x}`);
    else assert.ok(b.position.x > 10, 'the wall must be thin enough to need sweeping, or this test proves nothing');
  }
});

test('a ball rolls over seams between floor tiles without hopping', () => {
  const world = new PhysicsWorld();
  for (let i = 0; i < 30; i++) world.addBody(new Body({ type: 'static', position: [i * 2, -0.5, 0], shapes: [box([2, 1, 4])] }));
  // Already rolling: spin matches speed, so friction has nothing to correct.
  const b = world.addBody(new Body({ position: [0, 0.5, 0], velocity: [12, 0, 0], angularVelocity: [0, 0, -24], shapes: [ball(0.5)] }));
  let highest = 0;
  run(world, 3, () => { highest = Math.max(highest, b.position.y); });
  assert.ok(b.position.x > 32, `seams slowed it down: reached ${b.position.x} of 36`);
  assert.ok(highest < 0.51, `hopped to ${highest}`);
});

test('a kinematic platform carries what stands on it', () => {
  const world = new PhysicsWorld();
  const platform = world.addBody(new Body({ type: 'kinematic', position: [0, 0, 0], shapes: [box([4, 0.5, 4])] }));
  const b = world.addBody(new Body({ position: [0, 0.75, 0], shapes: [box([1, 1, 1])] }));
  run(world, 4, (i) => {
    // Speeds up at 2 m/s² for a second, which friction can match, then holds 2 m/s.
    const t = (i + 1) * DT;
    platform._target = { position: new Vec3(t < 1 ? t * t : 2 * t - 1, 0, 0), rotation: new Quat() };
  });
  near(platform.position.x, 7, 1e-6, 'platform position');
  near(b.position.x, platform.position.x, 0.05, 'rider position');
});

test('capsules rest on boxes, spheres and each other', () => {
  const world = withFloor();
  const lying = world.addBody(new Body({ position: [0, 1, 0], rotation: [0, 0, 90], shapes: [new CapsuleShape({ radius: 0.3, height: 2 })] }));
  run(world, 3);
  near(lying.position.y, 0.3, 0.01, 'lying capsule');
  const top = world.addBody(new Body({ position: [0, 1.5, 0], rotation: [0, 0, 90], fixedRotation: true, shapes: [new CapsuleShape({ radius: 0.3, height: 2 })] }));
  run(world, 0.5);
  near(top.position.y, 0.9, 0.05, 'capsule on capsule');
});

test('raycast finds the nearest shape and its surface normal', () => {
  const world = new PhysicsWorld();
  world.addBody(new Body({ type: 'static', position: [5, 0, 0], rotation: [0, 0, 0], shapes: [box([1, 1, 1])] }));
  world.addBody(new Body({ type: 'static', position: [9, 0, 0], shapes: [ball(1)] }));
  world.addBody(new Body({ type: 'static', position: [0, 5, 0], rotation: [0, 0, 90], shapes: [new CapsuleShape({ radius: 0.5, height: 3 })] }));
  const o = new Vec3();
  const hit = world.raycast(o, new Vec3(2, 0, 0), 50);
  near(hit.distance, 4.5, 1e-9);
  near(hit.normal.x, -1, 1e-9);
  near(world.raycast(new Vec3(7, 0, 0), new Vec3(1, 0, 0), 50).distance, 1, 1e-9, 'sphere');
  const cap = world.raycast(o, new Vec3(0, 1, 0), 50);
  near(cap.distance, 4.5, 1e-9, 'capsule');
  near(cap.normal.y, -1, 1e-9);
  assert.equal(world.raycast(o, new Vec3(1, 0, 0), 4), null, 'beyond the maximum distance');
  assert.equal(world.raycast(o, new Vec3(0, 0, 1), 50), null);
});

test('raycast respects rotation and layer masks', () => {
  const world = new PhysicsWorld();
  world.addBody(new Body({ type: 'static', position: [5, 0, 0], rotation: [0, 45, 0], shapes: [box([1, 1, 1], { layer: 2 })] }));
  near(world.raycast(new Vec3(), new Vec3(1, 0, 0), 50).distance, 5 - Math.SQRT1_2, 1e-6);
  assert.equal(world.raycast(new Vec3(), new Vec3(1, 0, 0), 50, { mask: 1 }), null);
});

test('shapes on layers that ignore each other pass through', () => {
  const world = withFloor();
  const ghost = world.addBody(new Body({ position: [0, 2, 0], shapes: [ball(0.5, { mask: 2 })] }));
  run(world, 2);
  assert.ok(ghost.position.y < -5);
});

test('a point joint keeps a pendulum attached', () => {
  const world = new PhysicsWorld();
  const b = world.addBody(new Body({ position: [2, 0, 0], shapes: [ball(0.2)], canSleep: false }));
  world.addJoint(new PointJoint({ bodyA: b, anchor: [0, 0, 0] }));
  let worst = 0, lowest = 0;
  run(world, 5, () => {
    worst = Math.max(worst, Math.abs(b.position.length() - 2));
    lowest = Math.min(lowest, b.position.y);
  });
  assert.ok(worst < 0.05, `stretched by ${worst}`);
  assert.ok(lowest < -1.95, 'should swing through the bottom');
});

test('a taut chain pinned at both ends calms down and stays connected', () => {
  // Joint correction that leaks into real velocity makes exactly this setup thrash forever.
  const world = new PhysicsWorld({ gravity: [0, -18, 0] });
  const links = [], joints = [];
  const seam = (i) => new Vec3(0, -2.8 * (i / 13) * (1 - i / 13), -i * 1.08);
  for (let i = 0; i <= 13; i++) {
    const previous = links.at(-1);
    if (i < 13) {
      const along = seam(i + 1).sub(seam(i));
      links.push(world.addBody(new Body({
        position: seam(i).addScaled(along, 0.5), rotation: new Quat().setLookDirection(along), mass: 3, shapes: [box([2.8, 0.16, 1], { mask: 0 })],
      })));
      joints.push(world.addJoint(new PointJoint({ bodyA: links[i], bodyB: previous, anchor: seam(i) })));
    } else {
      joints.push(world.addJoint(new PointJoint({ bodyA: previous, anchor: seam(i) })));
    }
  }
  run(world, 25);
  const fastest = Math.max(...links.map((b) => b.velocity.length()));
  assert.ok(fastest < 0.2, `still moving at ${fastest}`);
  for (const j of joints) assert.ok(j._gap(new Vec3()).length() < 0.02, 'a joint came apart');
});

test('a hinge turns only around its axis, and its motor reaches the set speed', () => {
  const world = new PhysicsWorld();
  const b = world.addBody(new Body({ position: [1, 0, 0], shapes: [box([2, 0.2, 0.2])], canSleep: false, angularDamping: 0 }));
  world.addJoint(new HingeJoint({ bodyA: b, anchor: [0, 0, 0], axis: [0, 1, 0], motorSpeed: -3, maxTorque: 500 }));
  run(world, 3);
  near(b.angularVelocity.y, 3, 0.05, 'motor speed');
  near(b.position.length(), 1, 0.02, 'distance from the pivot');
  near(new Vec3(0, 1, 0).applyQuat(b.rotation).y, 1, 1e-3, 'tilt');
});

test('a rope goes taut at its length, and a spring settles where forces balance', () => {
  const world = new PhysicsWorld();
  const a = world.addBody(new Body({ position: [0, 0, 0], shapes: [ball(0.2)], mass: 1 }));
  world.addJoint(new DistanceJoint({ bodyA: a, anchorB: [0, 1, 0], length: 3, rope: true }));
  const s = world.addBody(new Body({ position: [5, 0, 0], shapes: [ball(0.2)], mass: 2 }));
  world.addJoint(new DistanceJoint({ bodyA: s, anchorB: [5, 2, 0], length: 2, stiffness: 100, damping: 10 }));
  run(world, 8);
  near(a.position.y, -2, 0.03, 'rope');
  near(s.position.y, -(2 * 9.81) / 100, 0.01, 'spring');
});

test('an off-center push spins a body the right way', () => {
  const world = new PhysicsWorld({ gravity: [0, 0, 0] });
  const b = world.addBody(new Body({ shapes: [box([1, 1, 1])], mass: 6 }));
  b.applyImpulse(new Vec3(0, 6, 0), new Vec3(0.5, 0, 0));
  near(b.velocity.y, 1, 1e-9);
  near(b.angularVelocity.z, 3, 1e-9); // torque impulse 3 over inertia 1
});

test('compound inertia follows the parallel axis theorem', () => {
  const b = new Body({ mass: 2, shapes: [ball(0.5, { offset: [2, 0, 0] }), ball(0.5, { offset: [-2, 0, 0] })] });
  const own = 0.4 * 2 * 0.25;
  near(1 / b.invInertia[0], own, 1e-9);
  near(1 / b.invInertia[4], own + 2 * 4, 1e-9);
});

test('a hundred mixed bodies dropped into a pit settle without sinking or escaping', () => {
  const world = withFloor();
  for (const [x, z] of [[3.5, 0], [-3.5, 0], [0, 3.5], [0, -3.5]]) {
    world.addBody(new Body({ type: 'static', position: [x, 25, z], shapes: [box([x ? 1 : 8, 50, z ? 1 : 8])] }));
  }
  const bodies = [];
  for (let i = 0; i < 100; i++) {
    const shape = [box([0.8, 0.6, 1]), ball(0.4), new CapsuleShape({ radius: 0.25, height: 1.2 })][i % 3];
    bodies.push(world.addBody(new Body({ position: [(i % 5) * 0.7 - 1.4, 1 + i * 0.35, ((i * 7) % 5) * 0.6 - 1.2], rotation: [i * 31, i * 17, i * 53], shapes: [shape] })));
  }
  run(world, 15);
  for (const b of bodies) {
    assert.ok(Number.isFinite(b.position.y) && Number.isFinite(b.rotation.w), 'position must be finite');
    assert.ok(b.position.y > 0.2, `sank to ${b.position.y}`);
    assert.ok(Math.abs(b.position.x) < 3 && Math.abs(b.position.z) < 3, 'went through a wall');
    assert.ok(b.velocity.length() < 0.3, `still moving at ${b.velocity.length()}`);
  }
});
