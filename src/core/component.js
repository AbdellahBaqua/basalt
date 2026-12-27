/**
 * Base class for everything attached to an entity. Override only the hooks you need;
 * the scene calls a hook only on components that actually define it.
 *
 *   class Spin extends Component {
 *     onUpdate(dt) { this.entity.rotation.multiply(...); }
 *   }
 */
export class Component {
  /** @type {import('./entity.js').Entity} */
  entity = null;
  enabled = true;
  _started = false;
  _registered = false;

  /**
   * `props` are copied onto the component when it is added to an entity. They can't be applied
   * here: a subclass's own field defaults run after this constructor and would overwrite them.
   */
  constructor(props) {
    this._props = props;
  }

  get scene() { return this.entity?.scene ?? null; }
  /** Null when the scene is running without an engine, such as in tests. */
  get engine() { return this.scene?.engine ?? null; }

  /** The component joined a scene. */
  onAttach() {}
  /** Runs once, just before the component's first update. */
  onStart() {}
  /** Runs at the fixed physics rate. Apply forces and move kinematic bodies here. */
  onFixedUpdate(_dt) {}
  /** Runs once per rendered frame. */
  onUpdate(_dt) {}
  /** Runs after every onUpdate; the right place for cameras that follow something. */
  onLateUpdate(_dt) {}
  /** The component is leaving the scene. */
  onDetach() {}

  // Physics hooks. They need a RigidBody on the same entity.
  onCollisionEnter(_hit) {}
  onCollisionStay(_hit) {}
  onCollisionExit(_hit) {}
  onTriggerEnter(_other) {}
  onTriggerExit(_other) {}
}
