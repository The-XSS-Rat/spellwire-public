// The player's zoom: bounded, one step per wheel notch, and kept when it cannot be stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { view, setZoom, zoomIn, zoomOut, zoomReset, wheelZoom, clampZoom, ZOOM_MIN, ZOOM_MAX } from '../src/ui/zoom.ts';

test('zoom stays between its bounds, whatever asks for it', () => {
  assert.equal(clampZoom(0.1), ZOOM_MIN);
  assert.equal(clampZoom(9), ZOOM_MAX);
  zoomReset();
  for (let i = 0; i < 20; i++) zoomIn();
  assert.equal(view.zoom, ZOOM_MAX);
  for (let i = 0; i < 40; i++) zoomOut();
  assert.equal(view.zoom, ZOOM_MIN);
  zoomReset();
  assert.equal(view.zoom, 1);
});

test('two + then two − come back to 100%', () => {
  zoomReset();
  zoomIn(); zoomIn();
  assert.equal(Math.round(view.zoom * 100), 132);
  zoomOut(); zoomOut();
  assert.equal(Math.round(view.zoom * 100), 100);
});

test('the wheel: a notch is one step, scrolling up zooms in, a flick is capped', () => {
  assert.ok(Math.abs(wheelZoom(1, -100) - 1.15) < 1e-9);
  assert.ok(Math.abs(wheelZoom(1, 100) - 1 / 1.15) < 1e-9);
  assert.ok(wheelZoom(1, -4) > 1 && wheelZoom(1, -4) < 1.01, 'a trackpad nudge is a small step');
  assert.ok(Math.abs(wheelZoom(1, -10000) - clampZoom(Math.pow(1.15, 3))) < 1e-9);
  setZoom(1);
});
