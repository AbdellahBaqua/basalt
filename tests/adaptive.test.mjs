import test from 'node:test';
import assert from 'node:assert/strict';
import { AdaptiveResolution } from '../src/graphics/adaptive.js';

/** Simulates a 60 Hz screen: a frame waits for the next refresh after the slower of CPU and GPU. */
function simulate({ gpuFullRes, cpu = 0.004, seconds = 60, refresh = 1 / 60 }) {
  const renderer = { renderScale: 1 }, governor = new AdaptiveResolution(renderer), scales = [];
  const frame = () => Math.max(1, Math.ceil(Math.max(gpuFullRes * renderer.renderScale ** 2, cpu) / refresh - 1e-6)) * refresh;
  for (let t = 0; t < seconds;) {
    const dt = frame();
    governor.update(dt);
    t += dt;
    scales.push(renderer.renderScale);
  }
  return { scale: renderer.renderScale, frame: frame(), scales };
}

test('a fast GPU stays at full resolution', () => {
  assert.equal(Math.min(...simulate({ gpuFullRes: 0.008 }).scales), 1);
});

test('a slow GPU drops to a resolution it can keep up with, and mostly stays there', () => {
  const { scales } = simulate({ gpuFullRes: 0.03, seconds: 90 });
  const late = scales.slice(-2000);
  assert.ok(late.every((s) => s < 1 && s >= 0.55));
  const smooth = late.filter((s) => 0.03 * s * s <= 1 / 60).length / late.length;
  assert.ok(smooth > 0.9, `only ${(smooth * 100).toFixed(0)}% of frames were smooth`);
});

test('it leaves the resolution alone when pixels are not the problem', () => {
  assert.equal(simulate({ gpuFullRes: 0.005, cpu: 0.03 }).scale, 1);
  assert.equal(simulate({ gpuFullRes: 0.005, refresh: 1 / 30 }).scale, 1);
});

test('long pauses are ignored', () => {
  const renderer = { renderScale: 1 }, governor = new AdaptiveResolution(renderer);
  for (let i = 0; i < 500; i++) governor.update(1);
  assert.equal(renderer.renderScale, 1);
});
