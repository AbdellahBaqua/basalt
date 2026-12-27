import test from 'node:test';
import assert from 'node:assert/strict';
import { Vec3 } from '../src/math/vec3.js';
import { Quat } from '../src/math/quat.js';
import { Mat4, Frustum } from '../src/math/mat4.js';
import { color, damp, dampAngle, Random } from '../src/math/util.js';

const near = (a, b, eps = 1e-5) => assert.ok(Math.abs(a - b) <= eps, `${a} is not within ${eps} of ${b}`);
const nearVec = (v, [x, y, z], eps = 1e-5) => { near(v.x, x, eps); near(v.y, y, eps); near(v.z, z, eps); };

test('cross product is right-handed', () => {
  nearVec(new Vec3(1, 0, 0).cross(new Vec3(0, 1, 0)), [0, 0, 1]);
});

test('quaternion rotates the right way', () => {
  const q = new Quat().setAxisAngle(new Vec3(0, 1, 0), Math.PI / 2);
  nearVec(new Vec3(1, 0, 0).applyQuat(q), [0, 0, -1]);
});

test('multiplying quaternions matches applying them one after another', () => {
  const a = Quat.from([20, 50, -30]), b = Quat.from([-70, 10, 15]);
  const both = new Vec3(1, 2, 3).applyQuat(a.clone().multiply(b));
  nearVec(both, new Vec3(1, 2, 3).applyQuat(b).applyQuat(a).toArray());
});

test('Euler angles apply yaw last', () => {
  const v = new Vec3(0, 0, -1).applyQuat(Quat.from([30, 90, 0]));
  nearVec(v, [-Math.cos(Math.PI / 6), 0.5, 0]);
});

test('look direction points -Z at the target, including straight up and down', () => {
  for (const d of [[1, 0, 0], [0.3, -0.4, 0.5], [0, 1, 0], [0, -1, 0], [0, 0, 1]]) {
    const dir = Vec3.from(d).normalize();
    nearVec(new Vec3(0, 0, -1).applyQuat(new Quat().setLookDirection(dir)), dir.toArray());
  }
});

test('integrating a constant spin turns by the expected angle', () => {
  const q = new Quat();
  for (let i = 0; i < 600; i++) q.integrate(0, Math.PI / 2 / 10, 0, 1 / 60);
  nearVec(new Vec3(1, 0, 0).applyQuat(q), [0, 0, -1], 1e-3);
});

test('matrix decompose undoes compose', () => {
  const p = new Vec3(1, -2, 3), q = Quat.from([25, 130, -40]), s = new Vec3(2, 0.5, 1.5);
  const p2 = new Vec3(), q2 = new Quat(), s2 = new Vec3();
  new Mat4().compose(p, q, s).decompose(p2, q2, s2);
  nearVec(p2, p.toArray());
  nearVec(s2, s.toArray());
  near(Math.abs(q.dot(q2)), 1);
});

test('matrix inverse gives identity', () => {
  const m = new Mat4().compose(new Vec3(4, 5, -6), Quat.from([10, 20, 30]), new Vec3(1, 2, 3));
  const i = new Mat4().invertFrom(m).multiply(m);
  new Mat4().m.forEach((v, k) => near(i.m[k], v));
});

test('perspective maps the near and far planes to -1 and 1', () => {
  const m = new Mat4().perspective(1, 1.5, 0.1, 100);
  near(new Vec3(0, 0, -0.1).applyMat4(m).z, -1, 1e-4);
  near(new Vec3(0, 0, -100).applyMat4(m).z, 1, 1e-4);
});

test('frustum keeps what the camera sees and rejects the rest', () => {
  const f = new Frustum().setFromMatrix(new Mat4().perspective(1, 1, 0.1, 100));
  assert.ok(f.intersectsSphere(0, 0, -10, 1));
  assert.ok(!f.intersectsSphere(0, 0, 10, 1));
  assert.ok(!f.intersectsSphere(50, 0, -10, 1));
  assert.ok(f.intersectsSphere(6, 0, -10, 2), 'a sphere crossing the edge counts as visible');
});

test('damping does not depend on the frame rate', () => {
  let a = 0, b = 0;
  for (let i = 0; i < 30; i++) a = damp(a, 10, 4, 1 / 30);
  for (let i = 0; i < 144; i++) b = damp(b, 10, 4, 1 / 144);
  near(a, b, 1e-9);
});

test('angle damping takes the short way round', () => {
  assert.ok(dampAngle(3.1, -3.1, 5, 0.1) > 3.1);
});

test('hex colors convert from sRGB to linear', () => {
  assert.deepEqual(color('#fff'), [1, 1, 1]);
  near(color('#808080')[0], 0.2158, 1e-3);
  assert.throws(() => color('#12345'), /Not a color/);
});

test('random sequences repeat for the same seed', () => {
  const a = new Random(7), b = new Random(7);
  for (let i = 0; i < 100; i++) {
    const v = a.next();
    assert.equal(v, b.next());
    assert.ok(v >= 0 && v < 1);
  }
});
