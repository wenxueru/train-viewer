import test from 'node:test';
import assert from 'node:assert/strict';
import { axes, elapsedLabel } from '../trainviewer/web/charts/axis.js';

test('elapsed time distinguishes missing timestamps from the start of a run', () => {
  const start = 1700000000;
  assert.deepEqual([undefined, 0, start + 0.001 - start, 61.9, 3600, 86400, 184500].map(elapsedLabel),
    ['—', '0s', '1ms', '1m 1s', '1h', '1d', '2d 3h 15m']);
});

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
  const linked = axes(model, { zoom: { x: [0, 100] }, logX: true });
  assert.equal(linked.x.value(0), 10);
  assert.equal(linked.x.value(1), 100);
  assert.equal(axes(model, { zoom: { x: [-10, 0] }, logX: true }), undefined);
});

test('both axes map data to screen coordinates and back in the selected scale', () => {
  const points = [-100, 0, 1, 10, 25, 100].map(x => ({ x, y: x }));
  const model = { type: 'line', series: [{ points }] };
  for (const [scale, min, middle] of [
    ['linear', 0, 50], ['log', 1, 10], ['sqrt', 0, 25], ['symlog', -100, 0],
  ]) {
    const zoom = { x: [min, 100], y: [min, 100] };
    const { x, y } = axes(model, { xScale: scale, yScale: scale, zoom });
    for (const axis of [x, y]) {
      assert.equal(axis.position(middle), 0.5);
      assert.equal(axis.value(0.5), middle);
      const ticks = axis.ticks(6);
      assert.ok(ticks.length >= 2);
      for (const tick of ticks) {
        assert.ok(tick >= min && tick <= 100);
        assert.ok(Math.abs(axis.value(axis.position(tick)) - tick) < 1e-10);
      }
    }
  }
});

test('a full-width zoom keeps the exact first and last sample', () => {
  const model = { type: 'line', series: [{ points: [2, 3].map(x => ({ x, y: x })) }] };
  for (const xScale of ['sqrt', 'symlog', 'log']) {
    const { x } = axes(model, { xScale });
    assert.deepEqual([x.value(0), x.value(1)], [2, 3]);
  }
});

test('linked sqrt zoom keeps zero while symlog preserves both signs', () => {
  const points = [{ x: -1, y: -1000 }, { x: 0, y: -99 }, { x: 9, y: 99 }];
  const model = { type: 'scatter', series: [{ points }] };
  const { x, y } = axes(model, { xScale: 'sqrt', yScale: 'symlog', zoom: { x: [-1, 9] } });
  assert.equal(x.value(0), 0);
  assert.equal(x.value(0.5), 2.25);
  assert.equal(y.position(0), 0.5);
  assert.ok(Math.abs(y.position(-9) + y.position(9) - 1) < 1e-12);
  assert.ok(y.ticks(6).includes(0));
  assert.equal(axes(model, { xScale: 'sqrt', zoom: { x: [-5, -1] } }), undefined);
  assert.equal(axes(model, { xScale: 'sqrt', zoom: { x: [-5, 0] } }).x.position(0), 0);
  const zero = axes({ type: 'line', series: [{ points: [{ x: 0, y: 0 }] }] },
    { xScale: 'sqrt', yScale: 'sqrt' });
  assert.equal(zero.x.value(0), 0);
  assert.equal(zero.y.position(0), 0);
});

test('valid raw points remain visible when smoothing falls outside the Y scale', () => {
  const model = { type: 'line', series: [{ points: [{ x: 1, y: -2, raw: 3 }] }] };
  assert.equal(axes(model, { yScale: 'sqrt' }), undefined);
  const { y } = axes(model, { yScale: 'sqrt', raw: true });
  assert.ok(y.position(3) > 0 && y.position(3) < 1);
});

test('scientific notation keeps more detail on hover than on ticks', () => {
  const points = [{ x: 0, y: 0 }, { x: 1, y: 1e8 }];
  const { y } = axes({ type: 'line', series: [{ points }] }, {});
  assert.equal(y.format(0.0000048464), '4.85e-6');
  assert.deepEqual([0, 0.001, -0.0000048464, 1234.5, 1e6, 123456789].map(y.readout),
    ['0', '0.001', '-4.8464e-6', '1,234.5', '1e+6', '1.2346e+8']);
});

test('hover keeps time and category labels on non-numeric axes', () => {
  const series = [{ points: [{ x: 61, y: 1, label: 'Experiment A' }] }];
  const relative = axes({ type: 'line', xKind: 'time', series }, {});
  const category = axes({ type: 'bar', series }, {});
  assert.equal(relative.x.readout(61), '1m 1s');
  assert.equal(category.x.readout(61), 'Experiment A');
});

test('zoomed axes distinguish adjacent large steps and close metric values', () => {
  const points = [{ x: 0, y: 0 }, { x: 1e6, y: 0.999991 }, { x: 1000020, y: 0.999992 }];
  const model = { type: 'line', xKind: 'step', series: [{ points }] };
  for (const scale of ['linear', 'log', 'sqrt', 'symlog']) {
    const { x, y } = axes(model, { xScale: scale, yScale: scale, zoom: { x: [1e6, 1000020] } });
    for (const axis of [x, y]) {
      const ticks = axis.ticks(5);
      assert.ok(ticks.length > 1);
      assert.equal(new Set(ticks.map(axis.format)).size, ticks.length);
      assert.equal(new Set(ticks.map(axis.readout)).size, ticks.length);
    }
  }
});

test('histogram domains include full bin widths and the count baseline', () => {
  const points = [{ x0: -3, x: -2, x1: -1, y: 4 }, { x0: -1, x: 1, x1: 3, y: 8 }];
  const { x, y } = axes({ type: 'histogram', series: [{ points }] }, {});
  assert.equal(x.value(0), -3);
  assert.equal(x.value(1), 3);
  assert.equal(y.value(0), 0);
  const clipped = axes({ type: 'histogram', series: [{ points }] }, { xScale: 'sqrt', zoom: { x: [0, 0.5] } });
  assert.ok(clipped.y.value(1) > 8);
});

test('outlier scaling preserves source samples and explicit bounds', () => {
  const points = Array.from({ length: 100 }, (_, x) => ({ x, y: x === 0 ? 10000 : x }));
  const model = { type: 'line', series: [{ points }] };
  const { y } = axes(model, { ignoreOutliers: true, yMin: 0 });
  assert.equal(y.value(0), 0);
  assert.ok(y.value(1) < 110);
  assert.equal(points[0].y, 10000);
});
