import assert from 'node:assert/strict';
import test from 'node:test';
import { measureAndroidViewport } from '../game/overlay/public/js/android-fit.js';
import {
  detectAndroidRenderProfile, effectiveAndroidQuality, limitAndroidResolution,
} from '../game/overlay/public/js/android-render.js';

const win = (android, { memory, native } = {}) => ({
  document: { documentElement: { hasAttribute: (name) => android && name === 'data-android-offline' } },
  navigator: { deviceMemory: memory, hardwareConcurrency: 2, maxTouchPoints: 5 },
  devicePixelRatio: 3,
  AndroidGameDevice: native,
});

test('PC-marker isolation holds even for touch, low memory and a mock native bridge', () => {
  const pc = detectAndroidRenderProfile(win(false, { memory: 1, native: { isLowRamDevice: () => true } }));
  assert.deepEqual(pc, { android: false, low: false, maxResolution: Infinity });
  assert.equal(limitAndroidResolution(2.5, pc), 2.5);
  assert.equal(effectiveAndroidQuality('high', pc), 'high');
});

test('Android default cap applies without assuming every touch/dual-core device has low memory', () => {
  for (const memory of [undefined, 0, 3, 4, 8, NaN]) {
    const android = detectAndroidRenderProfile(win(true, { memory }));
    assert.deepEqual(android, { android: true, low: false, maxResolution: 1.75 });
    assert.equal(limitAndroidResolution(2, android), 1.75);
    assert.equal(limitAndroidResolution(.75, android), .75);
    for (const quality of ['low', 'medium', 'high']) assert.equal(effectiveAndroidQuality(quality, android), quality);
  }
});

test('native Android low-RAM or low web memory caps only the render path', () => {
  for (const signals of [
    { memory: 8, native: { isLowRamDevice: () => true } },
    { memory: 2 },
    { memory: .5, native: { isLowRamDevice: () => { throw Error('bridge not ready'); } } },
  ]) {
    const low = detectAndroidRenderProfile(win(true, signals));
    assert.deepEqual(low, { android: true, low: true, maxResolution: 1 });
    assert.equal(limitAndroidResolution(2, low), 1);
    assert.equal(limitAndroidResolution(.75, low), .75);
    const preference = Object.freeze({ quality: 'high' });
    assert.equal(effectiveAndroidQuality(preference.quality, low), 'low');
    assert.equal(preference.quality, 'high');
  }
});

test('IME uses the available intersection without resizing design rem or subtracting keyboard twice', () => {
  const full = measureAndroidViewport({ width: 844, height: 390 });
  assert.deepEqual(full, { width: 844, designHeight: 390, top: 0, visible: 390, keyboard: false });
  for (const [height, visual, top, visible] of [
    [390, { height: 160 }, 0, 160], // visual-only (Chromium default)
    [160, { height: 160 }, 0, 160], // content/WebView resized as well
    [160, null, 0, 160], // native resized; no VisualViewport support
    [390, { height: 144, offsetTop: 20 }, 20, 144], // visual viewport panned to the editor
    [390, { height: 390, offsetTop: 20 }, 20, 370], // intersection, not extension outside the layout viewport
  ]) {
    const next = measureAndroidViewport({ width: 844, height, visual, editing: true }, full);
    assert.equal(next.designHeight, 390);
    assert.equal(next.top, top);
    assert.equal(next.visible, visible);
    assert.equal(next.keyboard, visible <= 342);
    assert.deepEqual(measureAndroidViewport({ width: 844, height: 390 }, next), full);
  }
});

test('rotation, split-window resizing, tiny viewport jitter and pinch/zoom are not mistaken for an IME', () => {
  const full = measureAndroidViewport({ width: 844, height: 390 });
  const ime = measureAndroidViewport({ width: 844, height: 160, editing: true }, full);
  assert.equal(measureAndroidViewport({ width: 390, height: 844, editing: true }, ime).designHeight, 844);
  assert.equal(measureAndroidViewport({ width: 844, height: 280, editing: false }, full).designHeight, 280);
  assert.equal(measureAndroidViewport({ width: 844, height: 390, visual: { height: 387 }, editing: true }, full).keyboard, false);
  assert.deepEqual(measureAndroidViewport({ width: 844, height: 390, visual: { height: 160, offsetTop: 80, scale: 2 }, editing: true }, full), full);
  assert.equal(measureAndroidViewport({ width: 0, height: 0 }, full), full);
});
