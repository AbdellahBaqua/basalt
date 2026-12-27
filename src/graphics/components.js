import { Component } from '../core/component.js';
import { Mat4, Frustum } from '../math/mat4.js';
import { Vec3 } from '../math/vec3.js';
import { color, DEG2RAD } from '../math/util.js';

/** Draws a geometry with a material. Entities that share both are drawn together in one call. */
export class MeshRenderer extends Component {
  constructor({ geometry, material, castShadow = true, receiveShadow = true, tint = [1, 1, 1, 1], skin = null } = {}) {
    super();
    if (!geometry || !material) throw new Error('MeshRenderer needs a geometry and a material');
    this.geometry = geometry;
    this.material = material;
    this.castShadow = castShadow;
    this.receiveShadow = receiveShadow;
    /** Linear RGBA multiplied into the color: vary it per object without making new materials. */
    this.tint = tint;
    /** @type {Skin | null} */
    this.skin = skin;
  }
}

/** Floats per instance in `InstancedMesh.data`: a column-major 4x4 world matrix, then a linear RGBA tint. */
export const INSTANCE_FLOATS = 20;

/**
 * Draws one geometry many times from a plain array, for things too numerous to be entities, such as grass.
 * Fill `data` with world matrices (the entity's own transform is ignored) and set `count`.
 * Several components can share one `data` array and split it by distance for levels of detail.
 */
export class InstancedMesh extends Component {
  constructor({ geometry, material, data, count = data.length / INSTANCE_FLOATS, near = 0, far = Infinity, castShadow = false, receiveShadow = true } = {}) {
    super();
    this.geometry = geometry;
    this.material = material;
    /** @type {Float32Array} */
    this.data = data;
    this.count = count;
    /** Only instances whose origin is at least `near` and less than `far` meters from the camera, seen from above, are drawn. */
    this.near = near;
    this.far = far;
    this.castShadow = castShadow;
    this.receiveShadow = receiveShadow;
  }
}

/** Joint hierarchy that deforms a mesh. Made by the glTF loader. */
export class Skin {
  constructor(joints, inverseBind) {
    this.joints = joints;
    this.inverseBind = inverseBind;
    this.matrices = new Float32Array(joints.length * 16);
    this._frame = -1;
  }

  /** Recomputes the joint matrices, once per frame however many meshes share the skin. */
  update(frame) {
    if (this._frame === frame) return;
    this._frame = frame;
    this.joints.forEach((joint, i) => {
      bind.m.set(this.inverseBind.subarray(i * 16, i * 16 + 16));
      out.multiplyMatrices(joint.worldMatrix, bind);
      this.matrices.set(out.m, i * 16);
    });
  }
}
const bind = new Mat4();
const out = new Mat4();

/** Looks along the entity's -Z axis. The first camera added to a scene becomes the active one. */
export class Camera extends Component {
  constructor({ fov = 60, near = 0.1, far = 500, orthographicSize = 0 } = {}) {
    super();
    /** Vertical field of view in degrees. */
    this.fov = fov;
    this.near = near;
    this.far = far;
    /** Above 0, the camera is orthographic and this is the height it sees. */
    this.orthographicSize = orthographicSize;
    this.aspect = 1;
    this.view = new Mat4();
    this.projection = new Mat4();
    this.viewProjection = new Mat4();
    this.inverseViewProjection = new Mat4();
    this.frustum = new Frustum();
    this.position = new Vec3();
  }

  onAttach() { this.scene.camera ??= this; }
  onDetach() { if (this.scene.camera === this) this.scene.camera = null; }

  /** Recomputes the matrices from the entity's transform. */
  update(aspect = this.aspect) {
    this.aspect = aspect;
    const world = this.entity.refreshWorldMatrix();
    this.view.invertFrom(world);
    this.position.set(world.m[12], world.m[13], world.m[14]);
    this.projectionFor(this.near, this.far, this.projection);
    this.viewProjection.multiplyMatrices(this.projection, this.view);
    this.inverseViewProjection.invertFrom(this.viewProjection);
    this.frustum.setFromMatrix(this.viewProjection);
  }

  projectionFor(near, far, target = new Mat4()) {
    if (this.orthographicSize > 0) {
      const h = this.orthographicSize / 2, w = h * this.aspect;
      return target.orthographic(-w, w, -h, h, near, far);
    }
    return target.perspective(this.fov * DEG2RAD, this.aspect, near, far);
  }

  /** Ray through a point on screen, given in 0..1 from the top left. */
  screenRay(x, y) {
    this.update();
    const ndcX = x * 2 - 1, ndcY = 1 - y * 2;
    const origin = new Vec3(ndcX, ndcY, -1).applyMat4(this.inverseViewProjection);
    const direction = new Vec3(ndcX, ndcY, 1).applyMat4(this.inverseViewProjection).sub(origin).normalize();
    return { origin, direction };
  }

  /** Where a world-space point lands on screen, in 0..1, or null if it is behind the camera. */
  worldToScreen(point) {
    this.update();
    const m = this.viewProjection.m;
    if (m[3] * point.x + m[7] * point.y + m[11] * point.z + m[15] <= 0) return null;
    const p = new Vec3().copy(point).applyMat4(this.viewProjection);
    return { x: p.x * 0.5 + 0.5, y: 0.5 - p.y * 0.5 };
  }
}

/**
 * Light source. Directional and spot lights shine along the entity's -Z axis.
 * One directional light per scene, which also casts the shadows; up to 16 point and spot lights are drawn,
 * nearest first.
 */
export class Light extends Component {
  constructor({ type = 'point', color: c = '#ffffff', intensity = 1, range = 10, angle = 45, softness = 0.3, castShadow = true } = {}) {
    super();
    if (!['point', 'spot', 'directional'].includes(type)) throw new Error(`Unknown light type "${type}"`);
    this.type = type;
    this.color = color(c);
    this.intensity = intensity;
    /** Distance at which point and spot lights have faded to nothing. */
    this.range = range;
    /** Full cone angle of a spot light, in degrees. */
    this.angle = angle;
    /** How much of the cone is spent fading out, 0 to 1. */
    this.softness = softness;
    this.castShadow = castShadow;
  }
}
