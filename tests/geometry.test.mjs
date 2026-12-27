import test from 'node:test';
import assert from 'node:assert/strict';
import { Geometry } from '../src/graphics/geometry.js';
import { Mat4 } from '../src/math/mat4.js';
import { Vec3 } from '../src/math/vec3.js';
import { Quat } from '../src/math/quat.js';

const shapes = {
  box: Geometry.box([1, 2, 3]),
  roundedBox: Geometry.roundedBox([1, 2, 3], 0.1, 3),
  sphere: Geometry.sphere(0.5, 24),
  capsule: Geometry.capsule(0.3, 1.6, 16),
  cylinder: Geometry.cylinder(0.3, 0.5, 2, 16),
  cone: Geometry.cone(0.5, 1, 16),
  torus: Geometry.torus(1, 0.25, 24, 12),
};

const vertex = (g, i) => new Vec3(g.positions[i * 3], g.positions[i * 3 + 1], g.positions[i * 3 + 2]);

for (const [name, g] of Object.entries(shapes)) {
  test(`${name}: triangles face outward and agree with the normals`, () => {
    for (let i = 0; i < g.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => g.indices[i + k]);
      const pa = vertex(g, a), face = vertex(g, b).sub(pa).cross(vertex(g, c).sub(pa));
      assert.ok(face.length() > 1e-9, `triangle ${i / 3} has no area`);
      const n = new Vec3();
      for (const k of [a, b, c]) n.add(new Vec3(g.normals[k * 3], g.normals[k * 3 + 1], g.normals[k * 3 + 2]));
      assert.ok(face.normalize().dot(n.normalize()) > 0.5, `triangle ${i / 3} is wound the wrong way`);
    }
  });

  test(`${name}: the surface is closed`, () => {
    // Signed volume only comes out right when there are no holes or flipped faces.
    let volume = 0;
    for (let i = 0; i < g.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => vertex(g, g.indices[i + k]));
      volume += a.dot(b.cross(c)) / 6;
    }
    const h = Math.PI;
    const expected = {
      box: 6, roundedBox: 6, sphere: (4 / 3) * h * 0.125, capsule: h * 0.09 * 1 + (4 / 3) * h * 0.027,
      cylinder: ((h * 2) / 3) * (0.09 + 0.15 + 0.25), cone: (h * 0.25) / 3, torus: 2 * h * h * 0.0625,
    }[name];
    assert.ok(Math.abs(volume - expected) / expected < 0.06, `volume ${volume}, expected about ${expected}`);
  });

  test(`${name}: normals are unit length`, () => {
    for (let i = 0; i < g.normals.length; i += 3) {
      assert.ok(Math.abs(Math.hypot(g.normals[i], g.normals[i + 1], g.normals[i + 2]) - 1) < 1e-4);
    }
  });
}

test('plane faces up', () => {
  const g = Geometry.plane(2, 2, 2);
  assert.ok(g.computeNormals().every((v, i) => Math.abs(v - (i % 3 === 1 ? 1 : 0)) < 1e-6));
});

test('bounds enclose every vertex', () => {
  const g = shapes.roundedBox;
  assert.ok(g.max.equals(new Vec3(0.5, 1, 1.5), 1e-6) && g.min.equals(new Vec3(-0.5, -1, -1.5), 1e-6));
  for (let i = 0; i < g.vertexCount; i++) assert.ok(vertex(g, i).distanceTo(g.center) <= g.radius + 1e-6);
});

test('merge and transform keep geometry valid', () => {
  const m = new Mat4().compose(new Vec3(5, 0, 0), Quat.from([0, 90, 0]), new Vec3(2, 1, 1));
  const g = Geometry.merge([Geometry.box([1, 1, 1]), Geometry.box([1, 1, 1]).transformed(m)]);
  assert.equal(g.triangleCount, 24);
  assert.ok(Math.abs(g.max.x - 5.5) < 1e-5 && Math.abs(g.max.z - 1) < 1e-5);
  for (let i = 0; i < g.normals.length; i += 3) assert.ok(Math.abs(Math.hypot(g.normals[i], g.normals[i + 1], g.normals[i + 2]) - 1) < 1e-5);
});
