import test from 'node:test';
import assert from 'node:assert/strict';
import { axes } from '../trainviewer/web/chart-axis.js';

test('synchronized zoom carries data values across linear and log panels', () => {
  const points = [{ x: 0, y: -1 }, { x: 10, y: 0.02 }, { x: 100, y: 0.1 }];
  const model = { type: 'line', series: [{ points }] };
  const zoom = { x: [1, 100], y: [0.01, 1] };
  const log = axes(model, { zoom, logX: true, logY: true });
  const linear = axes(model, { zoom: { x: zoom.x } });
  assert.equal(log.x.position(10), 0.5);
  assert.equal(log.y.value(0.5), 0.1);
  assert.equal(linear.x.value(0), 1);
  assert.equal(linear.x.value(1), 100);
  assert.ok(linear.y.value(0) > 0);
});

test('zoomed axes distinguish adjacent large steps and close metric values', () => {
  const points = [{ x: 0, y: 0 }, { x: 1e6, y: 0.999991 }, { x: 1000020, y: 0.999992 }];
  const model = { type: 'line', xKind: 'step', series: [{ points }] };
  const { x, y } = axes(model, { zoom: { x: [1e6, 1000020] } });
  for (const axis of [x, y]) {
    const ticks = axis.ticks(5);
    assert.ok(ticks.length > 1);
    assert.equal(new Set(ticks.map(axis.format)).size, ticks.length);
  }
});

test('histogram domains include full bin widths and the count baseline', () => {
  const points = [{ x0: -3, x: -2, x1: -1, y: 4 }, { x0: -1, x: 1, x1: 3, y: 8 }];
  const { x, y } = axes({ type: 'histogram', series: [{ points }] }, {});
  assert.equal(x.value(0), -3);
  assert.equal(x.value(1), 3);
  assert.equal(y.value(0), 0);
});

test('outlier scaling preserves source samples and explicit bounds', () => {
  const points = Array.from({ length: 100 }, (_, x) => ({ x, y: x === 0 ? 10000 : x }));
  const model = { type: 'line', series: [{ points }] };
  const { y } = axes(model, { ignoreOutliers: true, yMin: 0 });
  assert.equal(y.value(0), 0);
  assert.ok(y.value(1) < 110);
  assert.equal(points[0].y, 10000);
});
