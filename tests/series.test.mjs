import test from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, groupName, validateSpec } from '../trainviewer/web/series.js';

const first = {
  name: 'baseline', group: 'model', color: '#123456', start: 100,
  config: { lr: '0.01', batch: '32' },
  metrics: {
    loss: [[0, 10, 100], [1, 6, 101], [10, 2, 110]],
    'val/loss': [[0, 13, 101], [1, 10, 102]],
    tokens: [[1, 1000, 102], [10, 8000, 111]],
    time: [[0, 23, 100]],
  },
};
const second = {
  ...first, color: '#abcdef', config: { lr: '0.02' },
  metrics: { loss: [[0, 0, 100], [2, 4, 102]] },
};

test('line expressions join by step, omit missing values and preserve timestamps', () => {
  const [{ points }] = buildModel([first], {
    x: 'tokens', ys: ['loss'], xExpr: 'x / 1000',
    yExpr: 'abs(y - ${val/loss}) * ${config:batch} / 2^2',
  }).series;
  assert.deepEqual(points, [{ x: 1, y: 32 }]);
  const times = x => buildModel([first], { x, ys: ['loss'] }).series[0].points.map(p => p.x);
  assert.deepEqual(times('wall'), [100, 101, 110]);
  assert.deepEqual(times('time'), [0, 1, 10]);
  assert.deepEqual(times('metric:time'), [23]);
  const sampled = { ...first, sampled: ['tokens'], metrics: {
    loss: [[0, 4], [2, 2], [1, 3], [5, 1]], tokens: [[0, 0], [4, 400]],
  } };
  const line = buildModel([sampled], { x: 'tokens', ys: ['loss'] }).series[0];
  assert.deepEqual(line.points.map(p => p.x), [0, 200, 100]);
  for (const yExpr of ['x[0]', 'globalThis.alert()', '1 +', 'sqrt(2', 'constructor(x)']) {
    assert.throws(() => validateSpec({ yExpr }));
  }
  assert.throws(() => validateSpec({ regex: '[' }));
});

test('multi-metric regex merges explicit selections, templates, and per-run styles', () => {
  const { series } = buildModel([first], {
    ys: ['loss'], regex: 'loss$', legendTemplate: '${name} · ${metric} · ${config:lr}',
  });
  assert.deepEqual(series.map(s => s.name), ['baseline · loss · 0.01', 'baseline · val/loss · 0.01']);
  assert.deepEqual(series.map(line => line.lineStyle), ['solid', 'dashed']);
});

test('automatic X respects named and prefix W&B axes, manual overrides and incompatible runs', () => {
  const run = { ...first, axes: { '*': 'tokens', 'val/*': 'time', loss: 'wall' },
    metrics: { ...first.metrics, wall: [[0, 777]] } };
  const chart = (key, runs = [run], x = '@auto') => buildModel(runs, { ys: [key], x });
  assert.deepEqual(chart('loss').series[0].points, [{ x: 777, y: 10 }]);
  assert.equal(chart('val/loss').xLabel, 'time');
  assert.equal(chart('loss', [run], 'step').xKind, 'step');
  assert.equal(chart('loss', [first, run]).xKind, 'step');
  assert.equal(chart('loss', [run, { ...run, axes: { loss: 'tokens' } }]).xKind, 'step');
});

test('grouping aligns sparse runs within their extents and aggregates observations once', () => {
  const build = opts => buildModel([first, second], { ys: ['loss'], ...opts }).series;
  assert.equal(build({}).length, 2);
  const [line] = build({ groupBy: 'name', range: 'stddev' });
  assert.deepEqual(line.points.slice(0, 2), [
    { x: 0, y: 5, low: 0, high: 10 },
    { x: 1, y: 4, low: 2, high: 6 },
  ]);
  assert.deepEqual(line.points.at(-1), { x: 10, y: 2, low: 2, high: 2 });
  assert.equal(build({ groupBy: 'config:lr' }).length, 2);
  assert.equal(groupName(first, 'group'), 'model');
  assert.equal(groupName(first, 'config:unset'), 'Ungrouped');
  const [median] = build({ groupBy: 'all', aggregate: 'median', range: 'stderr' });
  assert.equal(median.points[0].high, 5 + Math.sqrt(25 / 2));
});

test('a single-observation run does not suppress grouped raw values when it sorts first', () => {
  const single = { ...first, metrics: { loss: [[1, 0]] } };
  const spec = { ys: ['loss'], groupBy: 'all', smoothing: 'ema', factor: 0.5 };
  const points = runs => buildModel(runs, spec).series[0].points;
  assert.equal(points([single, first])[1].raw, 3);
  assert.deepEqual(points([single, first]), points([first, single]));
});

test('highlighting tracks contributors per metric even with identical labels and colors', () => {
  const runs = [{ ...first, id: 'A' }, { ...first, id: 'B', metrics: { loss: [[0, 1]] } }];
  const spec = { ys: ['loss','tokens'], groupBy: 'name' };
  const grouped = buildModel(runs, spec).series;
  assert.deepEqual(grouped.map(line => line.runIds), [['A', 'B'], ['A']]);
  const singles = buildModel(runs, { ys: ['loss'] }).series;
  assert.deepEqual(singles.map(line => line.runIds), [['A'], ['B']]);
});

test('time-weighted EMA decays faster across a gap, window smoothers preserve raw observations', () => {
  const values = smoothing => buildModel([first], { ys: ['loss'], smoothing, factor: 0.5 }).series[0].points;
  assert.ok(values('twema').at(-1).y < values('ema').at(-1).y);
  assert.equal(values('running')[1].y, 6);
  assert.ok(values('gaussian')[0].y > values('running')[0].y);
  assert.deepEqual(values('gaussian').map(p => p.raw), values('none').map(p => p.y));
});

test('scatter, bars, and histogram use latest values or the selected histogram step', () => {
  const runs = [first, second];
  const scatter = buildModel(runs, { type: 'scatter', x: 'config:lr', ys: ['loss'] });
  assert.deepEqual(scatter.series.map(s => s.points[0].x), [0.01, 0.02]);
  const bar = buildModel(runs, { type: 'bar', ys: ['loss'], groupBy: 'group', aggregate: 'max' });
  assert.equal(bar.series[0].points[0].y, 4);
  const histograms = { weights: [
    { step: 1, edges: [0, 1, 3], counts: [4, 2] },
    { step: 5, edges: [0, 1], counts: [7] },
  ] };
  const histogram = buildModel([{ ...first, histograms }], { type: 'histogram', ys: ['weights'], histStep: 3 });
  assert.deepEqual(histogram.series[0].points[1], { x0: 1, x1: 3, x: 2, y: 2 });
});
