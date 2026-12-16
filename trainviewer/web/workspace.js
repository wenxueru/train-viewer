import { t } from './i18n.js';

const defaultColumns = 3;

export function newView(name, automatic = true) {
  return {
    name,
    automatic,
    hidden: [],
    groupBy: '',
    tab: 'metrics',
    panelColumns: defaultColumns,
    metricDepth: 1,
    settings: {},
    custom: [],
    omitted: [],
    overrides: {},
    sizes: {},
    sections: [],
    sectionSettings: {},
    order: [],
    collapsed: [],
  };
}

export function resetPanelGrid(view) {
  view.panelColumns = defaultColumns;
  delete view.panelHeight;
  // Reset heights from older views, including panels hidden by a search or fold.
  for (const [id, size] of Object.entries(view.sizes)) {
    if (size.wide) delete size.height;
    else delete view.sizes[id];
  }
}

function initialWorkspace() {
  return { active: 0, views: [newView('Overview')] };
}

// Each folder set has one document. Changes are serialized and checked against the
// last saved revision so an older tab cannot silently replace another view.
export class Workspace {
  constructor(notify) {
    this.notify = notify;
    this.data = initialWorkspace();
    this.revision = null;
    this.pending = false;
    this.saving = false;
  }

  get view() {
    return this.data.views[this.data.active];
  }

  async load() {
    const response = await fetch('api/workspace');
    if (!response.ok) throw new Error(t('Could not load saved views'));
    const data = await response.json();
    this.data = data.views?.length ? data : initialWorkspace();
    for (const view of this.data.views) {
      // Older views used Comfortable, Compact and Single column presets.
      view.panelColumns ??= [defaultColumns, 4, 1][view.layout] ?? defaultColumns;
      delete view.layout;
    }
    this.revision = response.headers.get('ETag');
    this.pending = false;
    this.notify('');
  }

  changed(delay = 100) {
    this.pending = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), delay);
  }

  async flush() {
    clearTimeout(this.timer);
    if (this.saving || !this.pending || !this.revision) return;
    this.saving = true;
    try {
      while (this.pending) {
        this.pending = false;
        const body = JSON.stringify(this.data);
        const response = await fetch('api/workspace', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'If-Match': this.revision },
          body,
          keepalive: body.length < 16000,
        });
        if (response.status === 412) {
          this.pending = true;
          this.notify(t('This workspace changed in another window.'), 'conflict');
          this.revision = null;
          return;
        }
        if (!response.ok) throw new Error();
        this.revision = response.headers.get('ETag');
        this.notify('');
      }
    } catch {
      this.pending = true;
      this.notify(t('Unable to save this view.'), 'retry');
    } finally {
      this.saving = false;
    }
  }
}

export function namesOf(runs, field) {
  return [...new Set(runs.flatMap(r => Object.keys(r[field] || {})))].sort();
}

export function inOrder(values, order, id = item => item) {
  const rank = new Map(order.map((key, index) => [key, index]));
  const position = value => rank.get(id(value)) ?? rank.size;
  return values.sort((a, b) => position(a) - position(b));
}

// Depth counts parent components only. The leaf is always part of the chart title.
function metricParts(key) {
  const parts = key.split('/').filter(Boolean);
  return parts.length ? parts : [key];
}

function metricLayout(key, depth = 1) {
  const parts = metricParts(key);
  const parents = parts.length - 1;
  const split = depth === 'all' ? parents : Math.min(depth, parents);
  return { section: parts.slice(0, split).join('/') || 'Metrics', title: parts.slice(split).join('/') };
}

export function metricLevels(automatic) {
  let max = 1;
  for (const panel of automatic) {
    if (panel.type === 'line') max = Math.max(max, metricParts(panel.ys[0]).length - 1);
  }
  return max;
}

export function autoPanels(runs) {
  const keys = namesOf(runs, 'metrics');
  keys.sort((a, b) => Number(b.includes('/')) - Number(a.includes('/')));
  const panels = keys.map(key => ({
    id: 'metric:' + key,
    type: 'line',
    ys: [key],
    ...metricLayout(key),
  }));
  for (const key of namesOf(runs, 'histograms')) {
    panels.push({ id: 'hist:' + key, title: key, type: 'histogram', ys: [key], section: 'Histograms' });
  }
  return panels;
}

export function buildPanels(view, automatic) {
  const panels = [...view.custom];
  if (view.automatic) {
    const omitted = new Set(view.omitted);
    panels.push(...automatic.filter(p => !omitted.has(p.id)));
  }
  const merged = panels.map(panel => {
    const edits = view.overrides[panel.id];
    const regroup =
      view.metricDepth && view.metricDepth !== 1 && panel.id.startsWith('metric:') && !edits?.section;
    const layout = regroup ? metricLayout(panel.ys[0], view.metricDepth) : null;
    return { ...panel, ...layout, ...edits };
  });
  return inOrder(merged, view.order, panel => panel.id);
}

// Keep full paths as keys so identically named branches have independent settings.
export function sectionPath(name) {
  const parts = name.split('/');
  if (parts.some(part => !part)) return [name];
  for (let i = 1; i < parts.length; i++) parts[i] = parts[i - 1] + '/' + parts[i];
  return parts;
}

export function expandSection(view, name) {
  const path = new Set(sectionPath(name));
  view.collapsed = view.collapsed.filter(key => !path.has(key));
}

export function sectionTree(view, panels) {
  const nodes = new Map();
  function ensure(name) {
    if (!nodes.has(name)) {
      let parent;
      for (const key of sectionPath(name)) {
        if (!nodes.has(key)) nodes.set(key, { name: key, parent, children: [], panels: [] });
        parent = key;
      }
    }
    return nodes.get(name);
  }
  view.sections.forEach(ensure);
  for (const panel of panels) ensure(panel.section).panels.push(panel);
  const names = inOrder([...nodes.keys()], view.sectionOrder || []);
  const roots = [];
  for (const name of names) {
    const node = nodes.get(name);
    const siblings = node.parent ? nodes.get(node.parent).children : roots;
    siblings.push(node);
  }
  return { roots, names, panels };
}

export function visibleSections(nodes, include, showEmpty) {
  const visible = [];
  for (const node of nodes) {
    const children = visibleSections(node.children, include, showEmpty);
    const panels = node.panels.filter(include);
    const count = children.reduce((sum, child) => sum + child.count, panels.length);
    const empty = !node.panels.length && !node.children.length;
    if (panels.length || children.length || (showEmpty && empty)) {
      visible.push({ ...node, children, panels, count, empty });
    }
  }
  return visible;
}

export function addSection(view, name) {
  view.sections.unshift(name);
  if (view.sectionOrder) view.sectionOrder = layoutOrder([name], view.sectionOrder);
}

export function setMetricDepth(view, automatic, depth) {
  // Older views saved generated names in the section order and in unrelated panel edits.
  if (view.metricDepth == null) {
    const generated = new Set();
    for (const panel of automatic) {
      generated.add(panel.section);
      const edits = view.overrides[panel.id];
      if (panel.type !== 'line' || edits?.section !== panel.section) continue;
      delete edits.section;
      if (edits.title === panel.title) delete edits.title;
    }
    if (view.sections.length) {
      view.sectionOrder ??= view.sections;
      view.sections = view.sections.filter(name => !generated.has(name));
    }
  }
  view.metricDepth = depth;
}

// A layout edit should retain positions hidden by another depth or by disabled automatic panels.
export function layoutOrder(saved = [], visible) {
  return [...new Set([...saved, ...visible])];
}

export function moveBefore(items, source, target, after = false) {
  const rest = items.filter(item => item !== source);
  const index = rest.indexOf(target);
  rest.splice(index < 0 ? rest.length : index + Number(after), 0, source);
  return rest;
}

export function movePanel(view, { names, panels }, panel, { section, id }, after = false) {
  // Section order otherwise follows the first panel encountered in each section.
  view.sectionOrder = layoutOrder(view.sectionOrder, names);
  if (section !== panel.section) {
    view.overrides[panel.id] = { ...view.overrides[panel.id], title: panel.title, section };
  }
  const order = layoutOrder(
    view.order,
    panels.map(item => item.id),
  );
  view.order = moveBefore(order, panel.id, id, after);
}
