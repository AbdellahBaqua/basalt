// Feeds the Input class the events a browser sends, in the order it sends them.
import test from 'node:test';
import assert from 'node:assert/strict';

const page = new EventTarget();
globalThis.addEventListener = page.addEventListener.bind(page);
globalThis.HTMLElement ??= class {};
globalThis.document = Object.assign(new EventTarget(), { documentElement: new EventTarget(), pointerLockElement: null, exitPointerLock() { this.pointerLockElement = null; } });
const { Input } = await import('../src/core/input.js');

function setup() {
  const element = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 0, top: 0 }) });
  document.pointerLockElement = null;
  const input = new Input(element);
  let clock = 1000;
  /** A pointer event reaches the element first, then the window. */
  const send = (type, { button = -1, buttons = 0, movementX = 0, movementY = 0, after = 16 } = {}) => {
    const make = () => {
      const e = new Event(type);
      const own = { pointerType: 'mouse', button, buttons, movementX, movementY, clientX: 50, clientY: 50, target: element, timeStamp: clock };
      for (const [k, value] of Object.entries(own)) Object.defineProperty(e, k, { value });
      return e;
    };
    clock += after;
    element.dispatchEvent(make());
    page.dispatchEvent(make());
  };
  return { input, element, send };
}

test('the left button works while the right one is held', () => {
  const { input, send } = setup();
  send('pointerdown', { button: 2, buttons: 2 });
  assert.ok(input.isDown('Mouse2'));
  input.endFrame();
  // This is what browsers send for a second button: a move, with the button that changed.
  send('pointermove', { button: 0, buttons: 3 });
  assert.ok(input.wasPressed('fire'), 'the shot is lost');
  assert.ok(input.isDown('Mouse2'), 'aiming should continue');
  input.endFrame();
  send('pointermove', { button: 0, buttons: 2 });
  assert.ok(!input.isDown('Mouse0'));
  send('pointermove', { button: 0, buttons: 3 });
  assert.ok(input.wasPressed('fire'), 'the second shot is lost');
  send('pointermove', { button: 2, buttons: 1 });
  assert.ok(!input.isDown('Mouse2') && input.isDown('Mouse0'));
  send('pointerup', { button: 0, buttons: 0 });
  assert.ok(!input.isDown('Mouse0'));
});

test('false mouse jumps are dropped, and quick real movements are kept', () => {
  const { input, send } = setup();
  for (const [movementX, after] of [[90, 16], [-110, 16], [400, 50], [12, 8]]) {
    send('pointermove', { movementX, after });
    assert.equal(input.mouse.dx, movementX);
    input.endFrame();
  }
  send('pointermove', { movementX: -640, after: 8 });
  assert.equal(input.mouse.dx, 0, 'half a screen in 8 ms');
  send('pointermove', { movementX: 7, after: 8 });
  assert.equal(input.mouse.dx, 7);
  input.endFrame();
  document.dispatchEvent(new Event('pointerlockchange'));
  send('pointermove', { movementX: 200 });
  assert.equal(input.mouse.dx, 0, 'the first movement after a capture');
});

test('capturing the mouse tries again after a refusal, and without raw movement', async () => {
  const { input, element } = setup(), asked = [];
  element.requestPointerLock = async (options) => {
    asked.push(options?.unadjustedMovement === true);
    if (options || asked.length < 3) throw new Error('refused');
    document.pointerLockElement = element;
  };
  assert.equal(await input.lockPointer(), true);
  assert.deepEqual(asked, [true, false, true, false]);

  document.pointerLockElement = null;
  element.requestPointerLock = async () => { throw new Error('refused'); };
  assert.equal(await input.lockPointer(), false);
});
