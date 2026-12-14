import { element as el, icon as svgIcon, choiceMenu } from './ui.js';
import { locale, t } from './i18n.js';
import { defaultStyle, light, patterns, lineStyle, lineSample } from './line-style.js';
import { groupName, groupStyles } from './series.js';
import { number } from './chart-axis.js';
import { inOrder, layoutOrder, moveBefore, namesOf } from './workspace.js';

const metadata = {
  name: 'Run name', group: 'Group', tags: 'Tags', state: 'State', format: 'Source',
  host: 'Host', project: 'Project', jobType: 'Job type', id: 'Path', start: 'Started',
  duration: 'Duration (s)', step: 'Last step',
};
const operators = {
  contains: 'contains', equals: 'is', excludes: 'excludes', regex: 'matches regex',
  gt: '>', gte: '≥', lt: '<', lte: '≤', exists: 'exists', missing: 'is missing',
};
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function fieldValue(run, field) {
  if (field.startsWith('config:')) {
    const key = field.slice(7);
    return Object.hasOwn(run.config, key) ? run.config[key] : undefined;
  }
  if (field.startsWith('metric:')) {
    const key = field.slice(7);
    return Object.hasOwn(run.metrics, key) ? run.metrics[key].at(-1)?.[1] : undefined;
  }
  if (field === 'tags') return run.tags.join(', ');
  if (field === 'step') return run.lastStep;
  if (field === 'id' && run.id === '.') return run.originalName;
  return run[field];
}

export function fieldGroups(runs) {
  return [
    [t('Run details'), Object.entries(metadata).map(([key, label]) => [key, t(label)])],
    [t('Configuration'), namesOf(runs, 'config').map(key => ['config:' + key, key])],
    [t('Latest metrics'), namesOf(runs, 'metrics').map(key => ['metric:' + key, key])],
  ];
}

function missing(value) {
  return value == null || value === '';
}

function applyColors(items, rule, dark) {
  const { field, stat } = rule;
  for (const item of items) {
    item.colorValue = fieldValue(item, field);
    if (field.startsWith('metric:') && stat !== 'latest' && !missing(item.colorValue)) {
      const combine = stat === 'min' ? Math.min : Math.max;
      for (const [, y] of item.metrics[field.slice(7)]) item.colorValue = combine(item.colorValue, y);
    }
  }
  const domain = [...new Set(items.map(r => r.colorValue).filter(v => !missing(v)))].sort(collator.compare);
  const numeric = domain.every(v => Number.isFinite(+v));
  const palette = new Map();
  const stops = dark ? [[89,179,254],[184,136,255],[255,122,99]] : [[0,127,194],[122,66,211],[212,62,41]];
  if (numeric) domain.sort((a, b) => a - b);
  const low = +domain[0], span = +domain.at(-1) - low;
  for (const [index, value] of domain.entries()) {
    if (!numeric) {
      palette.set(value, defaultStyle(index, dark).color);
      continue;
    }
    const ratio = span ? (value - low) / span : 0.5;
    // Blue to violet to coral. Keep contrast on each background.
    const i = ratio < 0.5 ? 0 : 1;
    const gradient = '#' + stops[i].map((a, j) =>
      Math.round(a + (stops[i+1][j] - a) * (ratio * 2 - i)).toString(16).padStart(2,'0')).join('');
    palette.set(value, gradient);
  }
  for (const run of items) {
    if (!run.manualColor) run.color = palette.get(run.colorValue) || '#8894a6';
  }
}

export function prepareRuns(runs, state, dark = false) {
  const overrides = new Map(Object.entries(state.runOverrides || {}));
  const pins = new Set(state.pinned);
  const items = runs.map(run => {
    let lastStep;
    for (const points of Object.values(run.metrics)) {
      const step = points.at(-1)?.[0];
      if (step != null && (lastStep == null || step > lastStep)) lastStep = step;
    }
    const edits = overrides.get(run.id);
    return {
      ...run, lastStep, originalName: run.name, name: edits?.name || run.name,
      group: edits?.group ?? run.group ?? '', tags: edits?.tags ?? run.tags ?? [],
      pinned: pins.has(run.id), manualColor: edits?.color,
      color: edits?.color || run.color, lineStyle: edits?.lineStyle,
    };
  });
  // Keep the grouping key intact and distinguish repeated names even after filtering.
  const byName = new Map();
  for (const item of items) {
    if (!byName.has(item.name)) byName.set(item.name, []);
    byName.get(item.name).push(item);
  }
  for (const group of byName.values()) {
    const seeds = group.map(run => run.config?.seed);
    const useSeed = !seeds.some(missing) && new Set(seeds).size === group.length;
    group.forEach((run, index) => {
      run.suffix = group.length === 1 ? '' : useSeed ? 'seed ' + seeds[index] : '#' + (index + 1);
      run.displayName = run.suffix ? run.name + ' · ' + run.suffix : run.name;
    });
  }
  if (state.colorBy) applyColors(items, state.colorBy, dark);
  if (!state.runSort && state.runOrder) inOrder(items, state.runOrder, run => run.id);
  if (!state.runSort && !pins.size) return items;
  return items.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (!state.runSort) return 0;
    const left = fieldValue(a, state.runSort);
    const right = fieldValue(b, state.runSort);
    if (missing(left) || missing(right)) return Number(missing(left)) - Number(missing(right));
    const result = Number.isFinite(+left) && Number.isFinite(+right)
      ? left - right : collator.compare(left, right);
    return state.runDesc ? -result : result;
  });
}

// Fill only the slots belonging to this subset, leaving the rest in place.
function replaceSlots(order, subset) {
  const slots = new Set(subset);
  let index = 0;
  return order.map(id => slots.has(id) ? subset[index++] : id);
}

export function reorderRuns(runs, state, ids, source, target, after) {
  const moved = moveBefore(ids, source, target, after);
  if (moved.indexOf(source) === ids.indexOf(source)) return false;
  const current = runs.map(run => run.id);
  let order = layoutOrder(state.runOrder, current);
  // Start from the displayed sort without losing slots for temporarily missing runs.
  if (state.runSort && state.runOrder) order = replaceSlots(order, current);
  state.runOrder = replaceSlots(order, moved);
  state.runSort = '';
  state.runDesc = false;
  return true;
}

function matcher(query, useRegex) {
  const text = query.trim();
  if (useRegex || (useRegex == null && text.length > 1 && text.startsWith('/') && text.endsWith('/'))) {
    const pattern = new RegExp(useRegex ? text : text.slice(1, -1), 'i');
    return value => pattern.test(value);
  }
  const lower = text.toLowerCase();
  return value => String(value).toLowerCase().includes(lower);
}

function predicate({ field, op, term }) {
  const matches = matcher(term, op === 'regex');
  return run => {
    const value = fieldValue(run, field);
    if (op === 'exists') return !missing(value);
    if (op === 'missing') return missing(value);
    if (missing(value)) return false;
    if (op === 'equals') {
      const values = field === 'tags' ? run.tags : [value];
      return values.some(v => String(v).toLowerCase() === term.toLowerCase());
    }
    if (op === 'excludes') return !matches(value);
    if (op === 'gt') return +value > +term;
    if (op === 'gte') return +value >= +term;
    if (op === 'lt') return +value < +term;
    if (op === 'lte') return +value <= +term;
    return matches(value);
  };
}

export function filterRuns(runs, state) {
  try {
    const conditions = (state.runFilters || []).map(predicate);
    if (state.runQuery) {
      const match = matcher(state.runQuery);
      conditions.push(run => [run.name, run.displayName ?? run.name, run.id, run.format, run.group, ...run.tags].some(match));
    }
    return { items: runs.filter(run => run.pinned || conditions.every(check => check(run))) };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return { items: [], error: t('Invalid regular expression') };
  }
}

// Solo is a temporary selection over the saved checkboxes. New live runs stay out of it.
export function hiddenRuns(runs, state) {
  if (!state.solo || !runs.some(run => run.id === state.solo)) return new Set(state.hidden);
  return new Set(runs.filter(run => run.id !== state.solo).map(run => run.id));
}

export function visibleRuns(runs, state) {
  const hidden = hiddenRuns(runs, state);
  return filterRuns(runs, state).items.filter(run => !hidden.has(run.id));
}

function icon(name) {
  const wrap = el('span', 'run-symbol');
  wrap.innerHTML = svgIcon(name);
  return wrap;
}

function button(label, action, symbol, cls = 'icon') {
  const node = el('button', cls);
  node.type = 'button';
  node.title = label;
  node.setAttribute('aria-label', label);
  node.append(symbol ? icon(symbol) : label);
  node.onclick = action;
  return node;
}

const presets = [
  ...light,
  '#41a5f5', '#f2b134', '#21bdc5', '#ba83ff', '#ec5252', '#63bd68', '#8492a6',
];

function styleButton(name, style, group, save) {
  const { color } = style;
  const title = group ? t('Change group color and line style for {0}', name) : t('Change run color and line style for {0}', name);
  const trigger = button(title, open, null, 'color-dot');
  trigger.replaceChildren();
  trigger.style.setProperty('--color', color);
  trigger.setAttribute('aria-haspopup', 'dialog');

  function open(event) {
    event.preventDefault();
    const current = trigger.popoverTargetElement;
    if (current) return current.hidePopover();
    const form = el('form', 'palette');
    form.popover = 'auto';
    form.setAttribute('role', 'dialog');
    form.setAttribute('aria-label', title);
    const heading = el('div', 'heading');
    const reset = button(t('Reset color'), () => commit(null), null, 'link');
    heading.append(el('strong', '', group ? t('Group color') : t('Run color')), reset);
    const grid = el('div', 'swatches');
    for (const value of presets) {
      const swatch = button(value.toUpperCase(), () => commit(value), null, 'swatch');
      swatch.replaceChildren();
      swatch.style.setProperty('--color', value);
      grid.append(swatch);
    }

    const custom = el('div', 'custom-color');
    const picker = input(t('Custom color'), color, 'color');
    picker.title = t('Custom color');
    const hex = input(t('Hex color'), color.toUpperCase());
    hex.autocomplete = 'off';
    hex.spellcheck = false;
    const apply = el('button', 'primary', t('Apply'));
    apply.type = 'submit';
    custom.append(picker, hex, apply);
    const lineHeading = el('div', 'heading line-heading');
    const auto = button(t('Auto'), () => commit(null, 'lineStyle'), null, 'link');
    auto.setAttribute('aria-pressed', !style.lineStyle);
    lineHeading.append(el('strong', '', t('Line style')),
      el('span', 'line-name', t(patterns[lineStyle(style)].label)), auto);
    const lines = el('div', 'line-choices');
    for (const [key, pattern] of Object.entries(patterns)) {
      const option = button(t(pattern.label), () => commit(key, 'lineStyle'), null, 'line-option');
      option.setAttribute('aria-pressed', lineStyle(style) === key);
      option.replaceChildren(lineSample(key, color));
      lines.append(option);
    }
    form.append(heading, grid, custom, lineHeading, lines);
    function sync() {
      let value = hex.value.trim().replace(/^#/, '').toLowerCase();
      if (value.length === 3) value = value.replace(/./g, '$&$&');
      const valid = /^[0-9a-f]{6}$/.test(value);
      hex.setCustomValidity(valid ? '' : t('Enter a hex color such as #3366FF.'));
      if (valid) picker.value = '#' + value;
      for (const [index, swatch] of [...grid.children].entries()) {
        swatch.setAttribute('aria-pressed', valid && picker.value === presets[index]);
      }
    }
    picker.oninput = () => {
      hex.value = picker.value.toUpperCase();
      sync();
    };
    hex.oninput = sync;
    sync();
    function commit(value, field = 'color') {
      form.hidePopover();
      save(field, value);
    }
    form.onsubmit = event => {
      event.preventDefault();
      commit(picker.value);
    };
    // A pending scroll from bringing the trigger into view can fire after opening.
    const list = trigger.closest('#runs');
    const initialScroll = list.scrollTop;
    function dismissOnScroll() {
      if (list.scrollTop !== initialScroll) form.hidePopover();
    }
    list.addEventListener('scroll', dismissOnScroll);
    form.ontoggle = event => {
      if (event.newState === 'closed') {
        list.removeEventListener('scroll', dismissOnScroll);
        trigger.popoverTargetElement = null;
        form.remove();
      }
    };
    trigger.after(form);
    trigger.popoverTargetElement = form;
    form.showPopover();
    const box = trigger.getBoundingClientRect();
    const left = Math.min(box.left, innerWidth - form.offsetWidth - 8);
    const above = box.top - form.offsetHeight - 4;
    const top = box.bottom + form.offsetHeight + 12 <= innerHeight ? box.bottom + 4 :
      above >= 8 ? above : innerHeight - form.offsetHeight - 8;
    form.style.left = Math.max(8, left) + 'px';
    form.style.top = Math.max(8, top) + 'px';
    (grid.querySelector('[aria-pressed=true]') || grid.firstChild).focus({ preventScroll: true });
  }
  return trigger;
}

function choices(label, entries, current) {
  const select = el('select');
  select.setAttribute('aria-label', label);
  for (const [value, title] of entries) {
    if (Array.isArray(title)) {
      if (!title.length) continue;
      const group = el('optgroup');
      group.label = value;
      for (const [key, name] of title) group.append(new Option(name, key));
      select.append(group);
    } else {
      select.append(new Option(title, value));
    }
  }
  if (current != null) {
    select.value = current;
    if (select.selectedIndex < 0) select.append(new Option(current, current, true, true));
  }
  return select;
}

function input(label, value, type = 'text') {
  const control = el('input');
  control.type = type;
  control.setAttribute('aria-label', label);
  control.value = value;
  return control;
}

function labeled(label, control) {
  const wrapper = el('label', 'run-field', label);
  wrapper.append(control);
  return wrapper;
}

function modal(title, fields, apply, reset) {
  const dialog = el('dialog', 'run-dialog');
  dialog.setAttribute('aria-label', title);
  const form = el('form');
  const actions = el('div', 'run-actions');
  const save = el('button', 'run-apply', t('Apply'));
  save.type = 'submit';
  const clear = button(t('Reset'), () => {
    dialog.close();
    reset();
  }, null, 'link');
  actions.append(clear, el('div', 'spacer'), button(t('Cancel'), () => dialog.close(), null, 'run-cancel'), save);
  form.append(el('h2', '', title), ...fields, actions);
  dialog.append(form);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  form.onsubmit = event => {
    event.preventDefault();
    if (apply() !== false) dialog.close();
  };
  dialog.showModal();
}

function runDetails(run) {
  const dialog = el('dialog', 'run-details');
  dialog.setAttribute('aria-label', t('Details for {0}', run.displayName));
  const heading = el('div', 'heading');
  const dot = el('span','dot');
  dot.style.setProperty('--color', run.color);
  heading.append(dot, el('h2','',run.displayName), el('div','spacer'),
    button(t('Close'), () => dialog.close(), 'close'));
  dialog.append(heading);
  function section(title, entries) {
    const fields = el('dl');
    for (const [name, value, code] of entries) {
      if (missing(value)) continue;
      fields.append(el('dt','',name), el('dd',code ? 'code' : '',value));
    }
    if (fields.childElementCount) dialog.append(el('h3','',title), fields);
  }
  section(t('Run details'), Object.entries(metadata)
    .filter(([key]) => key !== 'name')
    .map(([key, label]) => {
      const value = fieldValue(run, key);
      return [t(label), missing(value) ? null : format(value, key), key === 'id'];
    }));
  const environment = { runId:'Run ID', command:'Command', commit:'Git commit', os:'OS',
    python:'Python', gpu:'GPU', gpuCount:'GPU count', cuda:'CUDA' };
  section(t('Environment'), Object.entries(environment).map(([key,label]) =>
    [t(label), run.environment?.[key], key === 'command' || key === 'commit']));
  section(t('Configuration'), Object.entries(run.config || {}).sort(([a],[b]) => collator.compare(a,b)));
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

function editRun(run, state, onChange) {
  const name = input(t('Display name'), run.name);
  const color = input(t('Color'), run.color, 'color');
  const group = input(t('Group'), run.group);
  const tags = input(t('Tags'), run.tags.join(', '));
  name.placeholder = run.originalName;
  tags.placeholder = t('Comma-separated tags');
  const pair = el('div', 'run-pair');
  pair.append(labeled(t('Display name'), name), labeled(t('Color'), color));
  const overrides = new Map(Object.entries(state.runOverrides || {}));
  function commit() {
    state.runOverrides = Object.fromEntries(overrides);
    onChange();
  }
  modal(t('Edit run'), [pair, labeled(t('Group'), group), labeled(t('Tags'), tags)], () => {
    const edits = { ...overrides.get(run.id) };
    if (name.value.trim() !== run.name) edits.name = name.value.trim();
    if (color.value !== run.color) edits.color = color.value;
    if (group.value.trim() !== run.group) edits.group = group.value.trim();
    const newTags = [...new Set(tags.value.split(',').map(t => t.trim()).filter(Boolean))];
    if (newTags.join(', ') !== run.tags.join(', ')) edits.tags = newTags;
    overrides.set(run.id, edits);
    commit();
  }, () => {
    overrides.delete(run.id);
    commit();
  });
}

function sortDialog(groups, state, onChange) {
  const options = [['', t('Default order')]];
  if (state.runOrder) options.push(['@manual', t('Manual order')]);
  const field = choices(t('Sort by'), [...options, ...groups], state.runSort || (state.runOrder ? '@manual' : ''));
  const order = choices(t('Order'), [['asc', t('Ascending')], ['desc', t('Descending')]], state.runDesc ? 'desc' : 'asc');
  field.onchange = () => { order.disabled = !field.value || field.value === '@manual'; };
  field.onchange();
  function sort(key) {
    if (!key) delete state.runOrder;
    state.runSort = key === '@manual' ? '' : key;
    state.runDesc = !!state.runSort && order.value === 'desc';
    onChange();
  }
  modal(t('Sort runs'), [labeled(t('Sort by'), field), labeled(t('Order'), order)],
    () => sort(field.value), () => sort(''));
}

function filterDialog(groups, state, onChange) {
  const rules = el('div', 'run-rules');
  function addRule(initial = {}) {
    const row = el('div', 'run-rule');
    const field = choices(t('Field'), groups, initial.field);
    const operator = choices(t('Operator'), Object.entries(operators).map(([key, label]) => [key, t(label)]), initial.op);
    const value = input(t('Value'), initial.term || '');
    value.placeholder = t('Value');
    value.oninput = () => value.setCustomValidity('');
    operator.onchange = () => {
      value.disabled = ['exists', 'missing'].includes(operator.value);
      value.hidden = value.disabled;
      value.setCustomValidity('');
    };
    operator.onchange();
    row.append(field, operator, value, button(t('Remove condition'), () => row.remove(), 'close'));
    rules.append(row);
  }
  if (state.runFilters?.length) state.runFilters.forEach(addRule);
  else addRule();
  function commit(conditions) {
    state.runFilters = conditions;
    onChange();
  }
  const add = button(t('+ Add condition'), () => addRule(), null, 'link');
  modal(t('Match all conditions'), [rules, add], () => {
    const next = [];
    for (const row of rules.children) {
      const [field, operator, value] = row.children;
      const term = value.value.trim();
      const op = operator.value;
      if (!term && !value.disabled) continue;
      if (['gt', 'gte', 'lt', 'lte'].includes(op) && !Number.isFinite(+term)) {
        value.setCustomValidity(t('Enter a number.'));
      }
      if (op === 'regex') {
        try { matcher(term, true); }
        catch { value.setCustomValidity(t('Invalid regular expression.')); }
      }
      if (!value.reportValidity()) return false;
      next.push({ field: field.value, op, term });
    }
    commit(next);
  }, () => commit([]));
}

function colorDialog(groups, state, onChange) {
  const field = choices(t('Color by'), [['', t('Auto')], groups[1], [t('Metrics'), groups[2][1]]], state.colorBy?.field);
  const stat = choices(t('Value'), [['latest', t('Latest')], ['min', t('Min')], ['max', t('Max')]], state.colorBy?.stat);
  const statRow = labeled(t('Value'), stat);
  field.onchange = () => { statRow.hidden = !field.value.startsWith('metric:'); };
  field.onchange();
  function commit(rule) {
    state.colorBy = rule;
    onChange();
  }
  modal(t('Color by'), [labeled(t('Field'), field), statRow],
    () => commit(field.value ? { field: field.value, stat: stat.value } : null), () => commit(null));
}

// Live refresh can replace the sidebar during the double-click interval.
const pendingClicks = new WeakMap();

export function sidebar(container, runs, state, onChange, highlight) {
  const active = document.activeElement;
  const selection = active === container.querySelector('#findRun')
    ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = container.querySelector('#runs')?.scrollTop ?? 0;
  const heading = el('div', 'heading');
  const count = el('button', 'count');
  count.id = 'runCount';
  const countHint = el('span', 'count-hint');
  countHint.setAttribute('aria-hidden', 'true');
  heading.append(el('h2', '', t('Runs')), count, countHint);
  const search = el('label', 'search');
  const query = input(t('Filter runs'), state.runQuery || '', 'search');
  query.id = 'findRun';
  query.placeholder = t('Search runs');
  query.title = t('Search by name, path, source, group, tag or /regex/');
  search.append(icon('search'), query);

  const groups = fieldGroups(runs);
  function setGrouping(key) {
    state.groupBy = key;
    state.foldedRunGroups = [];
  }
  function openGrouping() {
    const fields = groups[0][1].filter(([key]) => ['name', 'group', 'tags', 'state', 'format', 'host'].includes(key));
    const options = [['', t('No grouping')], ['all', t('All runs')], ...fields];
    choiceMenu(group, [[t('Group by'), options], groups[1]], state.groupBy, key => {
      if (key !== state.groupBy) {
        setGrouping(key);
        onChange();
      }
      container.querySelector('#groupRuns').focus({ preventScroll: true });
    }, { alignTo: toolbar, search: groups[1][1].length > 8 && t('Search fields') });
  }
  const sort = button(t('Sort runs'), () => sortDialog(groups, state, onChange), 'sort');
  const filter = button(t('Filter conditions'), () => filterDialog(groups, state, onChange), 'filter');
  const toolbar = el('div', 'run-tools');
  const group = button(t('Group runs by field'), openGrouping, 'group');
  group.id = 'groupRuns';
  group.setAttribute('aria-haspopup', 'menu');
  group.setAttribute('aria-expanded', 'false');
  group.classList.toggle('active', !!state.groupBy);
  group.append(t('Group'));
  filter.append(t('Filter'));
  sort.append(t('Sort'));
  const palette = button(t('Color by'), () => colorDialog(groups, state, onChange), 'palette');
  palette.classList.toggle('active', !!state.colorBy);
  toolbar.append(filter, group, sort, palette);

  const activeRules = el('div', 'run-applied');
  function chip(label, remove) {
    const clear = button(t('Remove {0}', label), () => {
      remove();
      onChange();
    }, null, 'run-chip');
    clear.replaceChildren(el('span', '', label), icon('close'));
    activeRules.append(clear);
  }
  const fieldTitle = field => metadata[field] ? t(metadata[field]) : field.replace(/^metric:/, t('Latest') + ' · ').replace(/^config:/, t('Config') + ' · ');
  if (state.solo) {
    const run = runs.find(run => run.id === state.solo);
    chip(t('Solo · {0}', run?.displayName || state.solo), () => { delete state.solo; });
  }
  if (state.groupBy) {
    const label = state.groupBy === 'all' ? t('All runs') : fieldTitle(state.groupBy);
    chip(t('By {0}', label), () => setGrouping(''));
  }
  if (state.colorBy) {
    const { field, stat } = state.colorBy;
    const key = field.startsWith('metric:') ? t({latest:'Latest',min:'Min',max:'Max'}[stat]) + ' · ' + field.slice(7) : fieldTitle(field);
    chip(t('Color by {0}', key), () => { delete state.colorBy; });
    activeRules.lastChild.classList.add('color-rule');
  }
  if (state.runSort) {
    chip((state.runDesc ? '↓ ' : '↑ ') + fieldTitle(state.runSort), () => { state.runSort = ''; });
  }
  state.runFilters?.forEach(({ field, op, term }, index) => {
    const suffix = ['exists', 'missing'].includes(op) ? '' : ' ' + term;
    chip(fieldTitle(field) + ' ' + t(operators[op]) + suffix, () => state.runFilters.splice(index, 1));
  });

  const list = el('div');
  list.id = 'runs';
  const hint = el('div', 'run-hint');
  hint.hidden = true;
  list.onscroll = () => { hint.hidden = true; };
  container.replaceChildren(heading, search, toolbar, activeRules, list, hint);
  const hidden = hiddenRuns(runs, state);
  const folded = new Set(state.foldedRunGroups);
  const styles = groupStyles(runs, state.groupBy, state.groupColors, state.groupLines);
  const pending = pendingClicks.get(state) ?? { ids: new Set() };
  function applySelection(items = [], checked) {
    // Bulk changes leave the saved selection outside the group or filter intact.
    const target = items.length && state.solo ? new Set(state.hidden) : hidden;
    clearTimeout(pending.timer);
    pendingClicks.delete(state);
    for (const id of pending.ids) {
      if (hidden.has(id)) target.delete(id);
      else target.add(id);
    }
    pending.ids.clear();
    for (const r of items) {
      if (checked) target.delete(r.id);
      else target.add(r.id);
    }
    delete state.solo;
    state.hidden = [...target];
  }
  function toggle(items, checked) {
    applySelection(items, checked);
    onChange();
  }
  pending.commit = toggle;
  let drag;
  function finishDrag() {
    if (!drag) return;
    drag = null;
    list.classList.remove('dragging');
    list.querySelector('.moving')?.classList.remove('moving');
    list.querySelector('[data-drop]')?.removeAttribute('data-drop');
    if (pending.ids.size) pending.timer = setTimeout(() => pending.commit(), 0);
  }
  function bindRunOrder(row, label, id, ids) {
    ids.push(id);
    label.dataset.runId = id;
    label.draggable = true;
    label.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
    label.ondragstart = event => {
      clearTimeout(pending.timer);
      drag = { id, ids };
      hint.hidden = true;
      highlight(null);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-trainviewer-run', id);
      list.classList.add('dragging');
      row.classList.add('moving');
    };
    label.ondragend = finishDrag;
    row.ondragover = event => {
      if (drag?.ids !== ids || drag.id === id) return;
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      row.dataset.drop = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    };
    row.ondragleave = event => {
      if (!row.contains(event.relatedTarget)) delete row.dataset.drop;
    };
    row.ondrop = event => {
      if (drag?.ids !== ids || drag.id === id) return;
      event.preventDefault();
      const changed = reorderRuns(runs, state, ids, drag.id, id, row.dataset.drop === 'after');
      finishDrag();
      if (changed) onChange();
    };
    label.onkeydown = event => {
      if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const down = event.key === 'ArrowDown';
      const target = ids[ids.indexOf(id) + (down ? 1 : -1)];
      if (target == null) return;
      reorderRuns(runs, state, ids, id, target, down);
      onChange();
      document.activeElement.scrollIntoView({ block: 'nearest' });
    };
  }
  function runRow(run, nested, ids) {
    const row = el('div', nested ? 'run-item nested' : 'run-item');
    const dot = styleButton(run.displayName, run, false, (field, value) => {
      const edits = { ...state.runOverrides?.[run.id] };
      if (value) edits[field] = value;
      else delete edits[field];
      state.runOverrides = { ...state.runOverrides, [run.id]: edits };
      if (!Object.keys(edits).length) delete state.runOverrides[run.id];
      onChange();
    });
    const label = el('button', 'run');
    bindRunOrder(row, label, run.id, ids);
    label.setAttribute('aria-pressed', !hidden.has(run.id));
    function solo() {
      pendingClicks.delete(state);
      pending.ids.delete(run.id);
      if (pending.ids.size) applySelection();
      if (state.solo === run.id) delete state.solo;
      else state.solo = run.id;
      onChange();
    }
    // Batch rapid clicks on different rows without hiding the target of a double-click.
    label.onclick = event => {
      clearTimeout(pending.timer);
      if (event.detail === 2 || event.altKey) return solo();
      if (pending.ids.has(run.id)) pending.ids.delete(run.id);
      else pending.ids.add(run.id);
      if (!event.detail) return pending.commit();
      pendingClicks.set(state, pending);
      pending.timer = setTimeout(() => pending.commit(), 280);
    };
    const useSuffix = nested && state.groupBy === 'name' && run.suffix;
    label.setAttribute('aria-label', run.displayName);
    const title = el('span', 'run-title');
    title.append(el('span', 'name', useSuffix || run.name));
    if (!useSuffix && run.suffix) title.append(el('small', '', run.suffix));
    const step = run.lastStep == null ? '' : t('Step {0}', format(run.lastStep, 'step'));
    label.append(title, el('span', 'run-meta', [run.format, step].filter(Boolean).join(' · ')));
    function showDetails() {
      if (drag) return;
      highlight([run.id]);
      const box = row.getBoundingClientRect();
      const details = [run.format, t(run.state), run.group, ...run.tags].filter(Boolean);
      if (!missing(run.colorValue)) details.push(state.colorBy.field.replace(/^(metric|config):/, '') + ' = ' + run.colorValue);
      hint.replaceChildren(el('strong', '', run.displayName), el('div', '', details.join(' · ')), el('div', 'path', run.id));
      hint.append(el('div', 'gesture', t('Drag to reorder · Double-click to solo or restore')));
      hint.hidden = false;
      const left = box.right + 14;
      const beside = left + hint.offsetWidth < innerWidth;
      hint.style.left = (beside ? left : 8) + 'px';
      const top = beside ? box.top : box.bottom + 6;
      hint.style.top = Math.max(6, top + hint.offsetHeight > innerHeight - 8
        ? box.top - hint.offsetHeight - 6 : top) + 'px';
    }
    label.onpointerenter = showDetails;
    label.onfocus = () => { if (label.matches(':focus-visible')) showDetails(); };
    label.onpointerleave = label.onblur = () => { hint.hidden = true; highlight(null); };
    const pin = button(t(run.pinned ? 'Unpin {0}' : 'Pin {0}', run.displayName), () => {
      const pins = new Set(state.pinned);
      if (run.pinned) pins.delete(run.id);
      else pins.add(run.id);
      state.pinned = [...pins];
      if (!run.pinned) list.scrollTop = 0;
      onChange();
    }, 'pin');
    pin.setAttribute('aria-pressed', run.pinned);
    const info = button(t('Details for {0}', run.displayName), () => runDetails(run), 'info');
    row.append(dot, label, pin, info, button(t('Edit {0}', run.displayName), () => editRun(run, state, onChange), 'edit'));
    return row;
  }
  function groupRow(name, members) {
    const row = el('div', 'run-group');
    const check = el('input');
    check.type = 'checkbox';
    const title = groupName(members[0], state.groupBy, true);
    check.setAttribute('aria-label', t('Select group {0}', title));
    check.checked = members.every(r => !hidden.has(r.id));
    check.indeterminate = !check.checked && members.some(r => !hidden.has(r.id));
    check.onchange = () => toggle(members, check.checked);
    const label = button(title, () => {
      if (folded.has(name)) folded.delete(name);
      else folded.add(name);
      state.foldedRunGroups = [...folded];
      renderRows();
      onChange('save');
    }, 'down', 'run-group-name');
    label.onpointerenter = () => highlight(members.map(run => run.id));
    label.onpointerleave = () => highlight(null);
    label.setAttribute('aria-expanded', !folded.has(name));
    label.prepend(el('span', 'name', title), el('span', 'count', members.length));
    const dot = styleButton(title, styles.get(name), true, (property, value) => {
      const key = property === 'color' ? 'groupColors' : 'groupLines';
      const field = state.groupBy;
      const overrides = { ...state[key]?.[field], [name]: value };
      if (!value) delete overrides[name];
      state[key] = { ...state[key], [field]: overrides };
      if (!Object.keys(overrides).length) delete state[key][field];
      onChange();
    });
    row.append(check, dot, label);
    return row;
  }
  function renderRows() {
    const { items, error } = filterRuns(runs, state);
    const selected = items.filter(run => !hidden.has(run.id)).length;
    count.textContent = selected + '/' + runs.length;
    const allSelected = selected === items.length;
    const filtered = items.length !== runs.length;
    countHint.textContent = filtered
      ? t(allSelected ? 'Clear matches' : 'Select matches')
      : t(allSelected ? 'Deselect all' : 'Select all');
    count.disabled = !items.length;
    count.setAttribute('aria-label', items.length ? countHint.textContent : t('Runs'));
    count.title = t('{0} selected · {1} matching · {2} total', selected, items.length, runs.length);
    count.onclick = () => toggle(items, !allSelected);
    const grouped = new Map();
    const pinned = items.filter(run => run.pinned);
    for (const run of items) {
      const name = state.groupBy ? groupName(run, state.groupBy) : '';
      if (!grouped.has(name)) grouped.set(name, []);
      grouped.get(name).push(run);
    }
    const fragment = document.createDocumentFragment();
    if (pinned.length) {
      fragment.append(el('div', 'pin-label', t('Pinned')));
      const ids = [];
      for (const run of pinned) fragment.append(runRow(run, false, ids));
      fragment.append(el('div', 'pin-divider'));
    }
    const ungrouped = [];
    for (const [name, members] of grouped) {
      const style = styles.get(name);
      const nested = style && (state.groupBy !== 'name' || style.count > 1 || style.custom);
      if (nested) {
        fragment.append(groupRow(name, members));
        if (folded.has(name)) continue;
      }
      const ids = nested ? [] : ungrouped;
      for (const run of members) if (!run.pinned) fragment.append(runRow(run, nested, ids));
    }
    if (error || (!items.length && runs.length)) {
      fragment.append(el('p', 'run-notice', error || t('No matching runs')));
    }
    hint.hidden = true;
    list.replaceChildren(fragment);
  }
  query.oninput = () => {
    state.runQuery = query.value;
    renderRows();
    onChange('content');
  };
  renderRows();
  list.scrollTop = scroll;
  if (selection) {
    query.focus({ preventScroll: true });
    query.setSelectionRange(...selection);
  } else if (active?.id === count.id) {
    count.focus({ preventScroll: true });
  } else if (active?.dataset.runId) {
    list.querySelector(`.run[data-run-id="${CSS.escape(active.dataset.runId)}"]`)?.focus({ preventScroll: true });
  }
}

export function format(value, field) {
  if (missing(value)) return '—';
  if (field === 'state') return t(value);
  if (field === 'start') return new Date(value * 1000).toLocaleString(locale);
  if (field === 'step') return value.toLocaleString(locale);
  if (typeof value === 'number') return number(value);
  return value;
}

// Preserve the inspected columns when a live refresh replaces the table.
const positions = new WeakMap();

export function renderValue(cell, value, field) {
  const text = format(value, field);
  if (field === 'state' && value) {
    const badge = el('span', 'run-state', text);
    badge.dataset.state = value;
    cell.append(badge);
  } else {
    cell.textContent = text;
    if (typeof value === 'number' && field !== 'start') cell.classList.add('numeric');
  }
  if (!missing(value)) cell.title = String(value);
}

export function compare(container, runs, state, query, onChange) {
  const toolbar = el('div', 'run-comparison');
  const diff = el('input');
  diff.type = 'checkbox';
  diff.checked = Boolean(state.diffOnly);
  diff.onchange = () => {
    state.diffOnly = diff.checked;
    onChange('content');
  };
  const label = el('label', '', t('Diff only'));
  label.prepend(diff);
  toolbar.append(el('h2', '', t('Compare runs')), el('span', 'count', runs.length), el('div', 'spacer'), label);
  container.append(toolbar);
  let matches;
  try { matches = matcher(query || ''); }
  catch { return container.append(el('div', 'empty', t('Invalid regular expression'))); }
  const sheet = el('div', 'sheet run-sheet');
  const previous = positions.get(state);
  sheet.onscroll = () => positions.set(state, { left: sheet.scrollLeft, top: sheet.scrollTop });
  const table = el('table');
  const head = table.createTHead().insertRow();
  head.append(el('th', '', t('Field')));
  for (const run of runs) {
    const cell = el('th', 'compare-name', run.name);
    if (run.suffix) cell.append(el('small', '', run.suffix));
    const dot = el('span', 'dot');
    dot.style.setProperty('--color', run.color);
    cell.prepend(dot);
    cell.title = run.id;
    head.append(cell);
  }
  for (const [section, fields] of fieldGroups(runs)) {
    const body = el('tbody');
    for (const [field, title] of fields) {
      if (field === 'name') continue;
      const values = runs.map(run => fieldValue(run, field));
      if (values.every(missing)) continue;
      if (state.diffOnly && values.every(value => value === values[0])) continue;
      if (query && !matches(title) && !values.some(value => !missing(value) && (matches(value) || matches(format(value, field))))) continue;
      if (!body.rows.length) {
        const header = el('th', '', section);
        header.colSpan = runs.length + 1;
        body.insertRow().append(header);
      }
      const row = body.insertRow();
      row.append(el('th', '', title));
      for (const value of values) {
        const cell = el('td', '');
        renderValue(cell, value, field);
        row.append(cell);
      }
    }
    if (body.rows.length) table.append(body);
  }
  if (!table.tBodies.length) {
    container.append(el('div', 'empty', query ? t('No matching fields') : t('No differences in selected runs')));
    return;
  }
  sheet.append(table);
  container.append(sheet);
  if (previous) {
    sheet.scrollLeft = previous.left;
    sheet.scrollTop = previous.top;
  }
}
