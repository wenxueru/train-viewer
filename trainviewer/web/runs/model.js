import { locale, number, t } from '../i18n.js';
import { defaultStyle } from '../charts/line-style.js';
import { inOrder, layoutOrder, moveBefore, namesOf } from '../workspace.js';

export const metadata = {
  name: 'Run name',
  group: 'Group',
  tags: 'Tags',
  state: 'State',
  format: 'Source',
  host: 'Host',
  project: 'Project',
  jobType: 'Job type',
  id: 'Path',
  start: 'Started',
  duration: 'Duration (s)',
  step: 'Last step',
};
export const operators = {
  contains: 'contains',
  equals: 'is',
  excludes: 'excludes',
  regex: 'matches regex',
  gt: '>',
  gte: '≥',
  lt: '<',
  lte: '≤',
  exists: 'exists',
  missing: 'is missing',
};
export const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function rawField(run, field) {
  if (field.startsWith('config:')) {
    const key = field.slice(7);
    return run.config && Object.hasOwn(run.config, key) ? run.config[key] : undefined;
  }
  if (field === 'tags') return run.tags?.join(', ');
  return run[field];
}

// Use stable group keys for saved folds, and translate only generated labels.
export function groupName(run, groupBy, translate = false) {
  if (!groupBy) return run.displayName ?? run.name;
  if (groupBy === 'all') return translate ? t('All runs') : 'All runs';
  const value = rawField(run, groupBy);
  if (value == null || value === '') return translate ? t('Ungrouped') : 'Ungrouped';
  return translate && groupBy === 'state' ? t(value) : String(value);
}

// Resolve defaults from the full membership so hiding or sorting runs cannot
// change a group's appearance. Stored overrides belong to one grouping field.
export function groupStyles(runs, field, colors, lines) {
  const styles = new Map();
  if (!field) return styles;
  const overrides = new Map(Object.entries(colors?.[field] || {}));
  const lineOverrides = new Map(Object.entries(lines?.[field] || {}));
  for (const run of runs) {
    const name = groupName(run, field);
    if (!styles.has(name))
      styles.set(name, {
        count: 0,
        custom: overrides.has(name) || lineOverrides.has(name),
        lineStyle: lineOverrides.get(name),
      });
    const style = styles.get(name);
    style.count++;
    if (style.count === 1 || run.id < style.id) {
      style.id = run.id;
      style.lineCycle = run.lineCycle;
      style.color = overrides.get(name) ?? run.color;
    }
  }
  return styles;
}

// Tables and filters also expose derived fields. Legends keep the original log values.
export function fieldValue(run, field) {
  if (field.startsWith('metric:')) {
    const key = field.slice(7);
    return Object.hasOwn(run.metrics, key) ? run.metrics[key].at(-1)?.[1] : undefined;
  }
  if (field === 'step') return run.lastStep;
  if (field === 'id' && run.id === '.') return run.originalName;
  return rawField(run, field);
}

export function fieldGroups(runs) {
  return [
    [t('Run details'), Object.entries(metadata).map(([key, label]) => [key, t(label)])],
    [t('Configuration'), namesOf(runs, 'config').map(key => ['config:' + key, key])],
    [t('Latest metrics'), namesOf(runs, 'metrics').map(key => ['metric:' + key, key])],
  ];
}

export function missing(value) {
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
  const stops = dark
    ? [
        [89, 179, 254],
        [184, 136, 255],
        [255, 122, 99],
      ]
    : [
        [0, 127, 194],
        [122, 66, 211],
        [212, 62, 41],
      ];
  if (numeric) domain.sort((a, b) => a - b);
  const low = +domain[0],
    span = +domain.at(-1) - low;
  for (const [index, value] of domain.entries()) {
    if (!numeric) {
      palette.set(value, defaultStyle(index, dark).color);
      continue;
    }
    const ratio = span ? (value - low) / span : 0.5;
    // Blue to violet to coral. Keep contrast on each background.
    const i = ratio < 0.5 ? 0 : 1;
    const gradient =
      '#' +
      stops[i]
        .map((a, j) =>
          Math.round(a + (stops[i + 1][j] - a) * (ratio * 2 - i))
            .toString(16)
            .padStart(2, '0'),
        )
        .join('');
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
      ...run,
      lastStep,
      originalName: run.name,
      name: edits?.name || run.name,
      group: edits?.group ?? run.group ?? '',
      tags: edits?.tags ?? run.tags ?? [],
      pinned: pins.has(run.id),
      manualColor: edits?.color,
      color: edits?.color || run.color,
      lineStyle: edits?.lineStyle,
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
    const result =
      Number.isFinite(+left) && Number.isFinite(+right) ? left - right : collator.compare(left, right);
    return state.runDesc ? -result : result;
  });
}

// Fill only the slots belonging to this subset, leaving the rest in place.
function replaceSlots(order, subset) {
  const slots = new Set(subset);
  let index = 0;
  return order.map(id => (slots.has(id) ? subset[index++] : id));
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

export function matcher(query, useRegex) {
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
      conditions.push(run =>
        [run.name, run.displayName ?? run.name, run.id, run.format, run.group, ...run.tags].some(match),
      );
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

export function format(value, field) {
  if (missing(value)) return '—';
  if (field === 'state') return t(value);
  if (field === 'start') return new Date(value * 1000).toLocaleString(locale);
  if (field === 'step') return value.toLocaleString(locale);
  if (typeof value === 'number') return number(value);
  return value;
}
