import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Workspace, addSection, autoPanels, buildPanels, expandSection, layoutOrder, metricLevels, moveBefore,
  movePanel, newView, resetPanelGrid, sectionTree, setMetricDepth, visibleSections,
} from '../trainviewer/web/workspace.js';
import { format, groupName, groupStyles, prepareRuns, reorderRuns, visibleRuns } from '../trainviewer/web/runs/model.js';
import { buildModel } from '../trainviewer/web/charts/series.js';
import { defaultStyle } from '../trainviewer/web/charts/line-style.js';
import { setLanguage, t } from '../trainviewer/web/i18n.js';

test('switching language translates the chart UI while retaining group keys and data labels', ctx => {
  ctx.after(() => setLanguage('en'));
  const run = { name: 'Group', state: 'finished', metrics: { Step: [[3, 7]] } };
  const model = () => buildModel([run], { ys: ['Step'] });
  setLanguage('zh-CN');
  assert.equal(model().xLabel, '步数');
  assert.equal(format(1_000_001, 'step'), '1,000,001');
  assert.equal(model().yLabel, 'Step');
  assert.equal(model().series[0].name, 'Group');
  assert.equal(groupName(run, 'state'), 'finished');
  assert.equal(buildModel([run], { ys: ['Step'], groupBy: 'state' }).series[0].name, '已完成');
  assert.equal(t('Edit {0}', 'Group'), '编辑 Group');
  setLanguage('en');
  assert.equal(model().xLabel, 'Step');
  assert.equal(t('Edit {0}', 'Group'), 'Edit Group');
});

test('automatic lines change each time the seven colors repeat, in both themes', () => {
  for (const dark of [false, true]) {
    const runs = Array.from({ length: 36 }, (_, i) => ({
      name: String(i), metrics: { loss: [[0, i]] }, ...defaultStyle(i, dark),
    }));
    const { series } = buildModel(runs, { ys: ['loss'] });
    const styles = ['solid', 'dashed', 'dotted', 'dotdash', 'dotdotdash', 'solid'];
    for (const [i, line] of series.entries()) {
      assert.equal(line.color, series[i % 7].color);
      assert.equal(line.lineStyle, styles[Math.floor(i / 7)]);
    }
  }
});

test('run and group line overrides reset independently of color and visibility', () => {
  const runs = [7, 14].map(i => ({
    id: String(i).padStart(2, '0'), name: 'demo', metrics: { loss: [[0, i]] }, ...defaultStyle(i, false),
  }));
  const view = newView('Lines');
  view.runOverrides = { 14: { lineStyle: 'points', color: '#112233' } };
  view.groupLines = { name: { demo: 'solid' } };
  view.hidden = ['07'];
  function line(groupBy = '') {
    const items = prepareRuns(runs, view).reverse();
    const styles = groupStyles(items, groupBy, view.groupColors, view.groupLines);
    return buildModel(visibleRuns(items, view), { ys: ['loss'], groupBy }, styles).series[0];
  }
  assert.equal(line('name').lineStyle, 'solid');
  delete view.groupLines.name;
  assert.equal(line('name').lineStyle, 'dashed');
  assert.equal(line().lineStyle, 'points');
  delete view.runOverrides[14].lineStyle;
  assert.equal(line().lineStyle, 'dotted');
  assert.equal(line().color, '#112233');
});

test('group colors stay independent of run colors, sorting, visibility and other grouping fields', () => {
  const runs = ['a', 'b'].map(id => ({
    id, name: 'demo', group: 'demo', color: '#335577', metrics: { loss: [[0, 2]] },
  }));
  const view = newView('Colors');
  view.runOverrides = { a: { color: '#001122' } };
  view.groupColors = { name: { demo: '#ffaa33' } };
  const items = prepareRuns(runs, view).reverse();
  function colors(field, type = 'line') {
    const styles = groupStyles(items, field, view.groupColors);
    const spec = { groupBy: field, type, ys: ['loss'] };
    return buildModel(visibleRuns(items, view), spec, styles).series.map(s => s.color);
  }
  assert.deepEqual(colors(''), ['#335577', '#001122']);
  view.hidden = ['a'];
  assert.deepEqual(colors('name'), ['#ffaa33']);
  assert.deepEqual(colors('name', 'bar'), ['#ffaa33']);
  assert.deepEqual(colors('group'), ['#001122']);
  delete view.groupColors.name;
  assert.deepEqual(colors('name'), ['#001122']);
  assert.deepEqual(colors(''), ['#335577']);
});

test('pins survive filters and sorting, while color ranges use all runs and honor manual colors', () => {
  const runs = ['a','b','c'].map((id, i) => ({
    id, name: id, config: { lr: 0.01 * i }, metrics: { loss: [[0, 1], [1, i], [2, 0]] },
  }));
  const view = { ...newView('Test'), pinned: ['b'], runQuery: 'a', runSort: 'name',
    colorBy: { field: 'metric:loss', stat: 'max' }, runOverrides: { a: { color: '#112233' } } };
  const items = prepareRuns(runs, view);
  assert.deepEqual(visibleRuns(items, view).map(run => run.id), ['b', 'a']);
  assert.equal(items[1].color, '#112233');
  assert.equal(items[2].colorValue, 2);
  assert.notEqual(items[0].color, items[2].color);
  view.hidden = ['b'];
  assert.deepEqual(visibleRuns(items, view).map(run => run.id), ['a']);
  view.colorBy = { field: 'config:lr' };
  delete view.runOverrides;
  assert.equal(new Set(prepareRuns(runs, view).map(run => run.color)).size, 3);
});

test('dragging starts from the displayed sort and preserves filtered and returning runs', () => {
  const runs = ['a', 'b', 'c', 'd'].map(id => ({ id, name: id, metrics: {} }));
  const view = { ...newView('Manual'), runSort: 'name', runDesc: true, runQuery: '/^[acd]$/' };
  const items = prepareRuns(runs, view);
  const visible = visibleRuns(items, view).map(run => run.id);
  assert.deepEqual(visible, ['d', 'c', 'a']);
  assert.equal(reorderRuns(items, view, visible, 'c', 'd', true), false);
  assert.equal(view.runSort, 'name');
  reorderRuns(items, view, visible, 'a', 'd', false);
  assert.equal(view.runSort, '');
  const ids = () => prepareRuns(runs, view).map(run => run.id);
  assert.deepEqual(ids(), ['a', 'd', 'b', 'c']);
  const absent = runs.splice(1, 1)[0];
  reorderRuns(prepareRuns(runs, view), view, ['a', 'd', 'c'], 'a', 'c', true);
  assert.deepEqual(ids(), ['d', 'c', 'a']);
  view.runSort = 'name';
  const sorted = prepareRuns(runs, view);
  reorderRuns(sorted, view, sorted.map(run => run.id), 'a', 'c', true);
  runs.push(absent, { id: 'new', name: 'new', metrics: {} });
  assert.deepEqual(ids(), ['c', 'a', 'b', 'd', 'new']);
});

test('solo changes displayed runs without overwriting the saved selection', () => {
  const view = newView('Inspect');
  const runs = ['one', 'two', 'three'].map(id => ({ id, name: 'same', metrics: {} }));
  const ids = () => visibleRuns(prepareRuns(runs, view), view).map(r => r.id);
  view.hidden = ['two'];
  view.solo = 'two';
  assert.deepEqual(ids(), ['two']);
  runs.push({ id: 'four', name: 'new', metrics: {} });
  view.solo = 'one';
  assert.deepEqual(ids(), ['one']);
  delete view.solo;
  assert.deepEqual(ids(), ['one', 'three', 'four']);
});

test('metric depth splits only parent paths and follows new logs at the deepest setting', () => {
  const view = newView('Overview');
  const key = 'train/encoder/block/loss';
  const automatic = autoPanels([{
    metrics: { [key]: [], 'train/loss': [], epoch: [] },
    histograms: { 'train/encoder/block/weights/distribution': [] },
  }]);
  assert.equal(metricLevels(automatic), 3);
  assert.equal(buildPanels(view, automatic)[0].title, 'encoder/block/loss');
  setMetricDepth(view, automatic, 2);
  const panels = buildPanels(view, automatic);
  assert.deepEqual(panels.map(p => [p.section, p.title]), [
    ['train/encoder', 'block/loss'], ['train', 'loss'], ['Metrics', 'epoch'],
    ['Histograms', 'train/encoder/block/weights/distribution'],
  ]);
  assert.equal(panels[0].id, 'metric:' + key);
  assert.deepEqual(panels[0].ys, [key]);
  const live = autoPanels([{ metrics: { 'train/encoder/attention/query/norm': [] } }]);
  setMetricDepth(view, automatic, 3);
  assert.equal(buildPanels(view, live)[0].title, 'query/norm');
  setMetricDepth(view, automatic, 'all');
  const [updated] = buildPanels(JSON.parse(JSON.stringify(view)), live);
  assert.equal(updated.section, 'train/encoder/attention/query');
  assert.equal(updated.title, 'norm');
});

test('changing depth respects manual placement and discards stale generated names in older views', () => {
  const view = newView('Overview');
  delete view.metricDepth;
  view.sections = ['Watch', 'train'];
  const automatic = autoPanels([{ metrics: { 'train/a/loss': [], 'train/b/loss': [], 'train/c/loss': [] } }]);
  view.overrides = {
    'metric:train/a/loss': { section: 'train', title: 'a/loss', smoothing: 0.3 },
    'metric:train/b/loss': { section: 'train', title: 'Renamed' },
    'metric:train/c/loss': { section: 'Watch', title: 'Pinned' },
  };
  setMetricDepth(view, automatic, 2);
  const panels = buildPanels(view, automatic);
  assert.deepEqual(sectionTree(view, panels).names, ['Watch', 'train', 'train/a', 'train/b']);
  assert.deepEqual(view.sections, ['Watch']);
  assert.deepEqual(panels.map(p => p.title), ['loss', 'Renamed', 'Pinned']);
  assert.equal(panels[0].smoothing, 0.3);
  view.overrides['metric:train/b/loss'].section = 'train';
  setMetricDepth(view, automatic, 'all');
  assert.deepEqual(buildPanels(view, automatic).map(p => p.section), ['train/a', 'train', 'Watch']);
});

test('metric branches combine direct charts and descendants, keeping full paths for repeated names', () => {
  const view = newView('Tree');
  view.metricDepth = 'all';
  view.sectionOrder = ['train', 'train/encoder', 'train/decoder', 'eval'];
  const panels = autoPanels([{ metrics: {
    'train/loss': [], 'train/encoder/mlp/loss': [], 'train/encoder/attention/loss': [],
    'train/decoder/loss': [], 'eval/encoder/loss': [],
  } }]);
  const { roots } = sectionTree(view, buildPanels(view, panels));
  const [train, evaluation] = visibleSections(roots, () => true, true);
  assert.equal(train.count, 4);
  assert.deepEqual(train.panels.map(p => p.id), ['metric:train/loss']);
  assert.deepEqual(train.children.map(n => [n.name, n.count]), [['train/encoder', 2], ['train/decoder', 1]]);
  assert.equal(evaluation.children[0].name, 'eval/encoder');
  view.collapsed = ['eval/encoder', 'train', 'train/encoder', 'train/decoder'];
  expandSection(view, 'train/encoder/mlp');
  assert.deepEqual(view.collapsed, ['eval/encoder', 'train/decoder']);
});

test('filtering prunes unmatched branches and counts only visible charts', () => {
  const view = newView('Tree');
  view.metricDepth = 2;
  view.sections = ['Watch'];
  const panels = autoPanels([{ metrics: { 'train/a/loss': [], 'train/b/loss': [], 'eval/b/f1': [] } }]);
  const { roots } = sectionTree(view, buildPanels(view, panels));
  const visible = visibleSections(roots, p => p.section === 'train/b', false);
  assert.deepEqual(visible.map(n => [n.name, n.count]), [['train', 1]]);
  assert.deepEqual(visible[0].children.map(n => n.name), ['train/b']);
  assert.deepEqual(visibleSections(roots, () => false, true).map(n => n.name), ['Watch']);
});

test('changing the root order at a shallow depth preserves hidden branch order', () => {
  const view = newView('Layout');
  const automatic = autoPanels([{ metrics: { 'train/a/loss': [], 'train/b/loss': [], 'eval/loss': [] } }]);
  view.sectionOrder = ['train', 'train/b', 'train/a', 'eval'];
  const tree = () => sectionTree(view, buildPanels(view, automatic));
  assert.deepEqual(tree().names, ['train', 'eval']);
  view.sectionOrder = moveBefore(layoutOrder(view.sectionOrder, tree().names), 'eval', 'train');
  setMetricDepth(view, automatic, 2);
  assert.deepEqual(tree().roots.map(node => node.name), ['eval', 'train']);
  assert.deepEqual(tree().roots[1].children.map(node => node.name), ['train/b', 'train/a']);
});

test('panel presets migrate and resized views keep their own grid and run table columns', async ctx => {
  const workspace = new Workspace(() => {});
  let saved = { active: 1, views: [{ layout: 0 }, { layout: 1, columns: ['step'] }, { layout: 2 }] };
  ctx.mock.method(globalThis, 'fetch', async (_, options) => {
    if (options?.method === 'PUT') saved = JSON.parse(options.body);
    return Response.json(saved, { headers: { ETag: '"1"' } });
  });
  await workspace.load();
  assert.deepEqual(workspace.data.views.map(view => view.panelColumns), [3, 4, 1]);
  workspace.view.panelColumns = 2;
  workspace.view.panelHeight = 260;
  workspace.changed();
  await workspace.flush();
  await workspace.load();
  assert.deepEqual(workspace.data.views, [
    { panelColumns: 3 }, { panelColumns: 2, panelHeight: 260, columns: ['step'] }, { panelColumns: 1 },
  ]);
});

test('resetting the grid clears legacy heights across sections and keeps full-width panels', () => {
  const view = newView('Overview');
  view.panelColumns = 4;
  view.panelHeight = 280;
  view.sizes = { 'metric:train/loss': { height: 400 }, 'metric:eval/loss': { height: 330, wide: true } };
  resetPanelGrid(view);
  assert.equal(view.panelColumns, newView('Overview').panelColumns);
  assert.equal(view.panelHeight, undefined);
  assert.deepEqual(view.sizes, { 'metric:eval/loss': { wide: true } });
});

test('recovering an unsaved view as a copy keeps the empty workspace independent', async ctx => {
  const workspace = new Workspace(() => {});
  const mine = workspace.view;
  mine.name = 'Local edits';
  ctx.mock.method(globalThis, 'fetch', async () => new Response('{}', { headers: { ETag: '"0"' } }));
  await workspace.load();
  workspace.data.views.push(mine);
  mine.hidden.push('run');
  assert.equal(workspace.view.name, 'Overview');
  assert.deepEqual(workspace.view.hidden, []);
});

test('moving panels preserves the section order and settings across reloads', () => {
  const view = newView('Layout');
  const automatic = autoPanels([{ metrics: { 'eval/a': [], 'train/b': [], 'train/c': [] } }]);
  view.order = ['metric:train/b', 'hidden', 'metric:eval/a', 'metric:train/c'];
  view.overrides['metric:train/b'] = { yScale: 'log' };
  const tree = sectionTree(view, buildPanels(view, automatic));
  movePanel(view, tree, tree.panels[0], { section: 'eval' });

  const restored = JSON.parse(JSON.stringify(view));
  const layout = () => sectionTree(restored, buildPanels(restored, automatic));
  const next = layout();
  assert.deepEqual(next.names, ['train', 'eval']);
  assert.deepEqual(next.roots[1].panels.map(p => p.title), ['a', 'b']);
  const [a, c, b] = next.panels;
  assert.equal(b.yScale, 'log');
  assert.deepEqual(restored.order, ['hidden', a.id, c.id, b.id]);

  movePanel(restored, next, a, c, true);
  const moved = layout();
  movePanel(restored, moved, b, moved.panels[1]);
  assert.deepEqual(layout().roots[0].panels.map(p => p.title), ['c', 'b', 'a']);
  // Recreating the now-empty automatic section should put it first.
  addSection(restored, 'eval');
  assert.deepEqual(layout().names, ['eval', 'train']);
});

test('view edits survive new logs without changing the original automatic panels', () => {
  const view = newView('Check');
  const automatic = autoPanels([{ metrics: { 'train/loss': [], lr: [] }, histograms: { lr: [] } }]);
  view.omitted.push('metric:lr');
  view.overrides['metric:train/loss'] = { section: 'Watch', title: 'Loss' };
  view.order = moveBefore(automatic.map(p => p.id), 'hist:lr', 'metric:train/loss');
  const live = automatic.concat(autoPanels([{ metrics: { 'eval/f1': [] } }]));
  const panels = buildPanels(JSON.parse(JSON.stringify(view)), live);
  assert.deepEqual(panels.map(p => [p.section, p.title]), [
    ['Histograms', 'lr'], ['Watch', 'Loss'], ['eval', 'f1'],
  ]);
  assert.equal(automatic[0].section, 'train');
});

test('same-name runs keep distinct labels through sorting and filtering but aggregate by name', () => {
  const runs = [12, 3, 1].map(seed => ({
    id: String(seed), name: 'experiment', config: { seed }, metrics: { loss: [[0, seed]] },
  }));
  const state = { ...newView('Check'), runSort: 'config:seed',
    runFilters: [{ field: 'metric:loss', op: 'gt', term: '1' }] };
  const selected = visibleRuns(prepareRuns(runs, state), state);
  assert.deepEqual(selected.map(r => r.displayName), ['experiment · seed 3', 'experiment · seed 12']);
  const { series } = buildModel(selected, { ys: ['loss'], groupBy: 'name' });
  assert.equal(series.length, 1);
  assert.equal(series[0].points[0].y, 7.5);
  state.hidden = ['12'];
  assert.equal(visibleRuns(prepareRuns(runs, state), state).length, 1);
});
