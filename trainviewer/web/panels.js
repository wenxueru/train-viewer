import { t } from './i18n.js';
import { axisKey, buildModel, groupStyles, resolveAxis } from './series.js';
import { detailRequest, detailLoader } from './detail.js';
import { plot } from './charts.js';
import { editPanel } from './editor.js';
import { $, icon, button, element, popup, defaults, controls, promptAction, empty } from './ui.js';
import { namesOf, sectionPath, expandSection, sectionTree, visibleSections, addSection, buildPanels, layoutOrder, moveBefore } from './workspace.js';

const content = $('#content');
const expanded = $('#expanded');
const zooms = new Map();
const observers = new Map();
const mounts = new WeakMap();
const resize = new ResizeObserver(entries => {
  for (const {target} of entries) {
    if (target === content.parentElement) balanceGrids();
    else observers.get(target)?.redraw?.();
  }
});

// Distribute panels across the minimum number of rows. Full-width cards use native auto-fit.
function balanceGrids() {
  const grids = content.querySelectorAll('.grid:has(> :nth-child(4)):not(:has(.wide))');
  const columns = Array.from(grids, grid => {
    const style = getComputedStyle(grid);
    const gap = parseFloat(style.columnGap);
    const min = parseFloat(style.getPropertyValue('--width'));
    const capacity = Math.max(1, Math.floor((grid.clientWidth + gap) / (min + gap)));
    const count = grid.childElementCount;
    return Math.ceil(count / Math.ceil(count / capacity));
  });
  grids.forEach((grid, i) => grid.style.setProperty('--columns', columns[i]));
}
// Reserve the grid positions, but only build controls and canvases near the viewport.
const visibility = new IntersectionObserver(entries => {
  for (const {target: card, isIntersecting} of entries) {
    if (!card.isConnected) continue;
    const chart = observers.get(card);
    if (isIntersecting && !chart) {
      mounts.get(card)();
    } else if (!isIntersecting && chart && dragging !== card && !card.matches('.moving, :focus-within')) {
      resize.unobserve(card);
      chart.controller?.abort();
      observers.delete(card);
      card.ondrop = card.ondragover = card.ondragleave = null;
      card.replaceChildren();
    }
  }
}, { root: $('main'), rootMargin: '350px 0px' });

let expandedId, dragging, highlighted, locked;
export function highlightRuns(ids) {
  highlighted = ids?.length ? new Set(ids) : null;
  for (const chart of observers.values()) {
    chart.sync.emphasize?.();
  }
}
export function unlockCursor() {
  if (!locked) return;
  locked = null;
  for (const chart of observers.values()) chart.sync.receive(null);
}
export const chartsBusy = () => Boolean(dragging) || [...observers.values()].some(chart => chart.controller);
export function resetZoom() {
  unlockCursor();
  zooms.clear();
}
export function clearCharts() {
  dragging = null;
  resize.disconnect();
  visibility.disconnect();
  for (const chart of observers.values()) chart.controller?.abort();
  observers.clear();
  highlighted = null;
}

export function settings(view, section) {
  const values = { ...defaults, ...view.settings, groupBy: view.groupBy };
  if (section) {
    for (const key of sectionPath(section)) {
      if (Object.hasOwn(view.sectionSettings, key)) Object.assign(values, view.sectionSettings[key]);
    }
  }
  return values;
}

function syncFor(axis, enabled, id) {
  let receiver;
  return {
    subscribe(callback) { receiver = callback; },
    highlightRuns,
    get highlighted() { return highlighted; },
    get lockedValue() {
      if (locked?.axis === axis && (enabled || locked.id === id)) return locked.value;
    },
    toggle(value) {
      const release = this.lockedValue != null;
      unlockCursor();
      if (release) return;
      locked = { axis, id, value };
      this.receive(value);
      this.publish(value);
    },
    publish(value) {
      if (!enabled) return;
      for (const chart of observers.values()) {
        if (chart.axis === axis && chart.sync !== this) chart.sync.receive(value);
      }
    },
    receive(value) { receiver?.(value); },
  };
}

function matchSearch(query) {
  if (query.length > 1 && query.startsWith('/') && query.endsWith('/')) {
    const pattern = new RegExp(query.slice(1,-1), 'i');
    return value => pattern.test(value);
  }
  return value => value.toLowerCase().includes(query.toLowerCase());
}

function setSection(view, panel, section) {
  if (section !== panel.section) {
    view.overrides[panel.id] = { ...view.overrides[panel.id], title: panel.title, section };
  }
}

function makeDraggable(handle, item, source, drop) {
  handle.draggable = true;
  handle.ondragstart = event => {
    dragging = source;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', source);
    item.classList.add('moving');
  };
  handle.ondragend = () => {
    dragging = null;
    item.classList.remove('moving');
    document.querySelectorAll('.drop-target').forEach(node => node.classList.remove('drop-target'));
  };
  item.ondragover = event => {
    if (!dragging || dragging === source) return;
    event.preventDefault();
    item.classList.add('drop-target');
  };
  item.ondragleave = event => {
    if (!item.contains(event.relatedTarget)) item.classList.remove('drop-target');
  };
  item.ondrop = event => {
    if (!dragging) return;
    event.preventDefault();
    const id = dragging;
    dragging = null;
    if (id !== source) drop(id, event);
  };
}

function panelSize(card, view, panel, change) {
  const size = view.sizes[panel.id] || {};
  const grip = element('div', 'size-grip');
  grip.title = t('Drag to resize · Double-click to reset');
  grip.ondblclick = () => {
    delete view.sizes[panel.id];
    change('content');
  };
  grip.onpointerdown = event => {
    if (event.button !== 0) return;
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    const initial = card.querySelector('.plot').clientHeight;
    const startX = event.clientX, startY = event.clientY;
    const wasWide = !!size.wide;
    dragging = card;
    grip.onpointermove = e => {
      const widthChange = e.clientX - startX;
      if (Math.abs(widthChange) > 32) {
        size.wide = widthChange > 0;
        card.classList.toggle('wide', size.wide);
      }
      size.height = Math.min(900, Math.max(140, initial + e.clientY - startY));
      card.style.setProperty('--plot-height', size.height + 'px');
    };
    grip.onlostpointercapture = () => {
      dragging = null;
      grip.onpointermove = null;
      view.sizes[panel.id] = size;
      change(wasWide === !!size.wide ? 'save' : 'content');
    };
  };
  card.append(grip);
}

export function dashboard(view, runs, selected, automatic, query, change, folds) {
  const panels = buildPanels(view, automatic);
  const { roots, names } = sectionTree(view, panels);
  const collapsed = new Set(folds.collapsed);
  const metrics = namesOf(runs, 'metrics');
  const allSettings = settings(view);
  const loadDetail = detailLoader(selected);
  const styles = new Map();
  function stylesFor(field) {
    if (!field) return;
    if (!styles.has(field)) styles.set(field, groupStyles(runs, field, view.groupColors, view.groupLines));
    return styles.get(field);
  }
  const specOf = panel => ({ ...settings(view, panel.section), ...panel });
  const resolved = new Map();
  function chartSpec(panel) {
    if (!resolved.has(panel)) {
      const spec = resolveAxis(selected, specOf(panel));
      resolved.set(panel, { spec, axis: axisKey(spec) });
    }
    return resolved.get(panel);
  }
  const panelById = new Map(panels.map(panel => [panel.id, panel]));
  const byId = id => panelById.get(id);
  const panelOrder = () => layoutOrder(view.order, panelById.keys());

  function reveal(id, section) {
    expandSection(view, section);
    $('#findMetric').value = '';
    change('content');
    const card = document.getElementById('panel-' + id);
    card?.scrollIntoView({block:'nearest'});
  }

  function edit(panel, section = 'Custom') {
    const spec = panel ? specOf(panel) : {
      ...settings(view, section), section, title: '', type: 'line', ys: [], legend: true,
    };
    const labels = names.map(sectionLabel);
    const display = sectionLabel(spec.section);
    editPanel({
      spec: { ...spec, section: display }, runs, sections: labels, creating: !panel,
      onSave(next) {
        // Section names key the saved layout and must survive a language change.
        if (next.section === display) next.section = spec.section;
        else next.section = names[labels.indexOf(next.section)] ?? next.section;
        next.title ||= next.ys.join(' · ') || next.regex;
        next.section ||= 'Custom';
        const id = panel?.id || 'user:' + crypto.randomUUID();
        const inherited = settings(view, next.section);
        const overrides = {};
        for (const [key,value] of Object.entries(next)) {
          if (key !== 'id' && value !== inherited[key]) overrides[key] = value;
        }
        if (id.startsWith('metric:')) {
          const previous = view.overrides[id];
          if (next.section === spec.section && !previous?.section) {
            delete overrides.section;
            if (next.title === spec.title && !previous?.title) delete overrides.title;
          }
        }
        if (!panel) {
          view.custom.unshift({ id });
          view.order.unshift(id);
        }
        view.overrides[id] = overrides;
        if (!names.includes(next.section)) addSection(view, next.section);
        zooms.delete(id);
        reveal(id, next.section);
      },
    });
  }

  function remove(panel) {
    if (panel.id.startsWith('user:')) {
      view.custom = view.custom.filter(item => item.id !== panel.id);
    } else {
      view.omitted.push(panel.id);
    }
    view.order = view.order.filter(id => id !== panel.id);
    delete view.overrides[panel.id];
    delete view.sizes[panel.id];
    zooms.delete(panel.id);
    change('content');
  }

  function zoom(panel, value) {
    unlockCursor();
    const { axis } = chartSpec(panel);
    zooms.set(panel.id, value && { ...value, axis });
    if (allSettings.syncZoom) {
      for (const other of panels) {
        if (other.id !== panel.id && chartSpec(other).axis === axis) {
          zooms.set(other.id, value && { x: value.x, axis });
        }
      }
    }
    for (const chart of observers.values()) {
      if (chart.id === panel.id || (allSettings.syncZoom && chart.axis === axis)) chart.updateZoom();
    }
  }

  function cardFor(panel, large = false) {
    const card = element('article','card metric-card');
    if (!large) {
      card.id = 'panel-' + panel.id;
      const size = view.sizes[panel.id];
      if (size?.wide) card.classList.add('wide');
      if (size?.height) card.style.setProperty('--plot-height', size.height + 'px');
      mounts.set(card, () => populate(card, panel, false));
      visibility.observe(card);
    } else {
      populate(card, panel, true);
    }
    return card;
  }

  function populate(card, panel, large) {
    const { spec, axis } = chartSpec(panel);
    const top = element('div','cardtop');
    const title = element('span','title',spec.title);
    title.title = spec.ys.join(', ') || spec.regex || spec.title;
    const handle = element('span','handle');
    handle.innerHTML = icon('drag');
    handle.title = t('Drag to move panel');
    if (!large) top.append(handle);
    top.append(title,element('div','spacer'));
    const request = spec.type === 'line' && detailRequest(selected, spec);
    const sampled = request && selected.some(request.sampled);
    const badge = element('span','count',t('Sampled'));
    top.append(badge);
    if (zooms.get(panel.id)?.axis !== axis) zooms.delete(panel.id);
    const reset = button('reset',t('Reset zoom'),() => zoom(panel,null));
    top.append(reset);
    if (!large) {
      top.append(button('edit',t('Edit {0}', spec.title),() => edit(panel)));
      top.append(button('expand',t('Expand {0}', spec.title),() => {
        expandedId = panel.id;
        expanded.showModal();
        change('paint');
      }));
      top.append(button('dots',t('Panel actions'),event => {
        const wide = view.sizes[panel.id]?.wide;
        const manual = panel.id.startsWith('user:');
        popup(event.currentTarget, [
          [t('Edit panel'), () => edit(panel)],
          [t('Duplicate panel'), () => {
            const id = 'user:' + crypto.randomUUID();
            view.custom.push({ id });
            view.overrides[id] = { ...panel, id, title: t('{0} copy', panel.title) };
            view.order = moveBefore(panelOrder(),id,panel.id,true);
            reveal(id, panel.section);
          }],
          [wide ? t('Standard width') : t('Full width'), () => {
            view.sizes[panel.id] = { ...view.sizes[panel.id], wide: !wide };
            reveal(panel.id, panel.section);
          }],
          !manual && view.overrides[panel.id] && [t('Reset panel'), () => {
            delete view.overrides[panel.id];
            zooms.delete(panel.id);
            change('content');
          }],
          [manual ? t('Delete panel') : t('Hide panel'), () => {
            if (!manual) return remove(panel);
            promptAction(t('Delete panel'), t('Delete'), element('p','',panel.title), () => remove(panel));
          }],
        ]);
      }));
      makeDraggable(handle,card,panel.id,(id,event) => {
        setSection(view,byId(id),panel.section);
        const rect = card.getBoundingClientRect();
        view.order = moveBefore(panelOrder(),id,panel.id,event.clientX > rect.left + rect.width / 2);
        change('content');
      });
    }
    const area = element('div','plot');
    card.append(top,area);
    if (!large) panelSize(card,view,panel,change);
    const canvas = element('canvas','');
    canvas.setAttribute('aria-label',t('{0}. Drag a box to zoom, Shift-drag to zoom horizontally, double-click to reset.', spec.title));
    const tip = element('div','tip');
    tip.hidden = true;
    area.append(canvas,tip);
    const sync = syncFor(axis, allSettings.syncHover, spec.id);
    const options = { ...spec, zoom: zooms.get(panel.id) };
    const chart = { id: spec.id, axis, sync, updateZoom };
    function modelFor(data, zoom) {
      const model = buildModel(data, { ...spec, zoom }, stylesFor(spec.groupBy));
      if (spec.xLabel) model.xLabel = spec.xLabel;
      if (spec.yLabel) model.yLabel = spec.yLabel;
      return model;
    }
    let overview, detail;
    observers.set(card, chart);
    try {
      overview = modelFor(selected);
      chart.redraw = plot(canvas, overview, options, value => zoom(panel, value), sync);
    } catch (error) {
      reset.hidden = !options.zoom;
      badge.hidden = true;
      area.replaceChildren(element('div','chart-message',error.message));
      return;
    }
    async function updateZoom(initial = false) {
      chart.controller?.abort();
      chart.controller = null;
      const range = zooms.get(spec.id);
      options.zoom = range;
      reset.hidden = !range;
      if (!chart.redraw) return;
      // A linked zoom can jump outside the last window. Fall back to the overview.
      if (!range || (detail && (range.x[0] < detail.x[0] || range.x[1] > detail.x[1]))) detail = null;
      const readLogs = range && sampled && !spec.xExpr && !spec.x.startsWith('config:') && (large || !expanded.open);
      let preview = detail?.model ?? overview;
      if (range && overview.groupSampled && !readLogs) preview = modelFor(selected, range);
      if (!initial || preview !== overview) chart.redraw(preview);
      if (detail?.full) return;
      badge.hidden = !sampled && !preview.groupSampled;
      badge.title = preview.groupSampled ? t('Grouped curves use a sample of the combined X values') :
        t('Long series use peak-preserving sampling');
      if (!readLogs) {
        badge.textContent = t('Sampled');
        return;
      }
      const controller = new AbortController();
      chart.controller = controller;
      const { signal } = controller;
      badge.textContent = t('Loading detail…');
      try {
        const runs = await loadDetail(request, range.x, signal);
        if (signal.aborted) return;
        const model = modelFor(runs, range);
        detail = { x: range.x, model, full: !model.groupSampled && !runs.some(request.sampled) };
        chart.redraw(model);
        badge.textContent = detail.full ? t('Full detail') : t('Sampled');
        badge.title = t('Recomputed from original logs for the selected range');
      } catch {
        if (!signal.aborted) {
          controller.abort();
          badge.textContent = t('Detail unavailable');
        }
      } finally {
        if (chart.controller === controller) chart.controller = null;
      }
    }
    updateZoom(true);
    resize.observe(card);
  }

  function sectionSettings(name, parent) {
    const box = element('div','');
    const values = settings(view, name);
    const patch = {};
    controls(box, values, metrics, (key, value) => { patch[key] = value; });
    const reset = element('button','link',t('Reset section settings'));
    reset.type = 'button';
    reset.onclick = () => {
      delete view.sectionSettings[name];
      $('#action').close();
      resetZoom();
      change('content');
    };
    box.append(reset);
    promptAction(t('{0} settings', sectionLabel(name)), t('Apply'), box, () => {
      const inherited = settings(view, parent);
      const changed = Object.entries(values).filter(([key,value]) => value !== inherited[key]);
      view.sectionSettings = { ...view.sectionSettings, [name]: Object.fromEntries(changed) };
      if ('x' in patch) resetZoom();
      change('content');
    });
  }

  function sectionLabel(name) {
    if (!['Metrics', 'Histograms', 'Custom'].includes(name)) return name;
    if (names.includes(t(name)) || metrics.some(key => key.startsWith(name + '/'))) return name;
    return t(name);
  }

  function sectionHeader({ name, parent, count, empty }, siblings) {
    const node = element('div','section-header');
    const group = element('button','group');
    group.innerHTML = icon('down');
    const label = parent ? name.slice(parent.length + 1) : sectionLabel(name);
    group.append(element('span','title',label),element('span','count',count));
    group.title = sectionLabel(name);
    group.id = 'branch-' + name;
    group.setAttribute('aria-expanded', !collapsed.has(name));
    group.onclick = () => {
      if (collapsed.has(name)) collapsed.delete(name);
      else collapsed.add(name);
      folds.collapsed = [...collapsed];
      change(query ? 'paint' : 'content');
      document.getElementById(group.id)?.focus({preventScroll: true});
    };
    node.append(group,element('div','spacer'));
    node.append(button('dots',t('{0} section options', sectionLabel(name)),event => {
      const index = siblings.findIndex(item => item.name === name);
      const move = (direction) => {
        const order = layoutOrder(view.sectionOrder, names);
        view.sectionOrder = moveBefore(order, name, siblings[index + direction].name, direction > 0);
        change('content');
      };
      popup(event.currentTarget,[
        [t('Add panel here'), () => edit(null,name)],
        [t('Section settings'), () => sectionSettings(name,parent)],
        index > 0 && [t('Move up'),() => move(-1)],
        index < siblings.length - 1 && [t('Move down'),() => move(1)],
        empty && [t('Remove empty section'),() => {
          view.sections = view.sections.filter(n => n !== name);
          if (view.sectionOrder) view.sectionOrder = view.sectionOrder.filter(n => n !== name);
          delete view.sectionSettings[name];
          change('content');
        }],
      ]);
    }));
    node.ondragover = event => {
      if (byId(dragging)) {
        event.preventDefault();
        node.classList.add('drop-target');
      }
    };
    node.ondragleave = e => {
      if (!node.contains(e.relatedTarget)) node.classList.remove('drop-target');
    };
    node.ondrop = event => {
      event.preventDefault();
      const panel = byId(dragging);
      if (!panel) return;
      dragging = null;
      setSection(view,panel,name);
      reveal(panel.id, name);
    };
    return node;
  }

  $('#addPanel').onclick = () => edit();
  expanded.onclose = () => {
    expandedId = null;
    $('#detail').replaceChildren();
    change('paint');
  };
  if (expanded.open) {
    const panel = byId(expandedId);
    if (panel) $('#detail').replaceChildren(cardFor(panel,true));
    else expanded.close();
  }
  if (!runs.length) return empty(t('Waiting for training logs'),t('TensorBoard events and .wandb files will appear here automatically.'));
  if (!selected.length) return empty(t('No runs selected'),t('Check your filters and select a run in the sidebar.'));
  let matches;
  try {
    matches = matchSearch(query);
  } catch (error) {
    return empty(t('Invalid regular expression'),error.message);
  }
  content.dataset.layout = ['comfortable','compact','single'][view.layout];
  const available = new Set(autoKeys(selected));
  const visible = visibleSections(roots, p =>
    (p.id.startsWith('user:') || view.overrides[p.id] || available.has(p.id)) &&
    (!query || [p.title, p.section, sectionLabel(p.section), ...p.ys, p.regex || ''].some(matches)), !query);

  function renderBranches(container, siblings) {
    for (const branch of siblings) {
      const { name, children, panels, empty } = branch;
      const node = element('div','metric-branch');
      node.setAttribute('role','group');
      node.setAttribute('aria-label',sectionLabel(name));
      node.append(sectionHeader(branch, siblings));
      container.append(node);
      if (collapsed.has(name)) continue;
      if (children.length) {
        const nested = element('div','section-children');
        renderBranches(nested, children);
        node.append(nested);
      }
      if (!panels.length && !empty) continue;
      const grid = element('div','grid');
      for (const panel of panels) grid.append(cardFor(panel));
      if (empty) {
        const add = element('button','new-slot',t('Add panel in {0}', sectionLabel(name)));
        add.onclick = () => edit(null,name);
        grid.append(add);
      }
      node.append(grid);
    }
  }
  renderBranches(content, visible);
  if (view.layout !== 2) resize.observe(content.parentElement);
  if (!content.childElementCount) {
    if (query) empty(t('No matches'),t('Try another search.'));
    else empty(t('No panels'),t('Add a panel or enable automatic panels in the layout menu.'));
  }
}

function autoKeys(runs) {
  return namesOf(runs,'metrics').map(k => 'metric:' + k)
    .concat(namesOf(runs,'histograms').map(k => 'hist:' + k));
}
