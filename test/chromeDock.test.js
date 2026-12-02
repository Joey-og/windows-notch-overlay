const assert = require('node:assert/strict');
const test = require('node:test');

const {
  computeDockRect,
  convertPhysicalRect,
  rectsIntersect
} = require('../src/main/chromeDock');

const OMNIBOX = { x: 100, y: 40, width: 900, height: 36 };
const SETTINGS = { width: 180, height: 32 };

test('rectsIntersect detects overlap and separation', () => {
  assert.equal(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 5, y: 5, width: 10, height: 10 }), true);
  assert.equal(rectsIntersect({ x: 0, y: 0, width: 10, height: 10 }, { x: 10, y: 0, width: 10, height: 10 }), false);
  assert.equal(rectsIntersect(null, { x: 0, y: 0, width: 1, height: 1 }), false);
});

test('dock rect anchors left of the install icon, vertically centered in the omnibox', () => {
  const payload = {
    omnibox: OMNIBOX,
    installIcon: { x: 940, y: 44, width: 28, height: 28 },
    omniboxActions: { x: 940, y: 44, width: 60, height: 28 }
  };
  const rect = computeDockRect(payload, SETTINGS, null);
  assert.deepEqual(rect, { x: 940 - 6 - 180, y: 42, width: 180, height: 32 });
});

test('dock rect falls back to the actions cluster, then to the omnibox right edge', () => {
  const withActions = computeDockRect({
    omnibox: OMNIBOX,
    installIcon: null,
    omniboxActions: { x: 950, y: 44, width: 50, height: 28 }
  }, SETTINGS, null);
  assert.equal(withActions.x, 950 - 6 - 180);

  const bare = computeDockRect({ omnibox: OMNIBOX, installIcon: null, omniboxActions: null }, SETTINGS, null);
  assert.equal(bare.x, 100 + 900 - 6 - 180);
});

test('dock rect refuses to dock when the free omnibox segment is too small', () => {
  const payload = {
    omnibox: { x: 100, y: 40, width: 300, height: 36 },
    installIcon: { x: 250, y: 44, width: 28, height: 28 },
    omniboxActions: null
  };
  assert.equal(computeDockRect(payload, SETTINGS, null), null);
  assert.equal(computeDockRect({ omnibox: null }, SETTINGS, null), null);
});

test('a still-valid saved position wins over the computed anchor', () => {
  const payload = {
    omnibox: OMNIBOX,
    installIcon: { x: 940, y: 44, width: 28, height: 28 },
    omniboxActions: null
  };
  const saved = { x: 500, y: 42, width: 180, height: 32, positioned: true };
  const rect = computeDockRect(payload, SETTINGS, saved);
  assert.equal(rect.x, 500);

  const staleSize = { x: 500, y: 42, width: 200, height: 32, positioned: true };
  assert.equal(computeDockRect(payload, SETTINGS, staleSize).x, 940 - 6 - 180);

  const wrongRow = { x: 500, y: 300, width: 180, height: 32, positioned: true };
  assert.equal(computeDockRect(payload, SETTINGS, wrongRow).x, 940 - 6 - 180);
});

test('physical UIA rects convert to DIPs with the display scale factor', () => {
  const displays = [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1.5 }];
  const rect = convertPhysicalRect({ x: 300, y: 150, width: 600, height: 90 }, displays);
  assert.deepEqual(rect, { x: 200, y: 100, width: 400, height: 60 });

  const unscaled = [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }];
  assert.deepEqual(
    convertPhysicalRect({ x: 10, y: 20, width: 30, height: 40 }, unscaled),
    { x: 10, y: 20, width: 30, height: 40 }
  );
});
