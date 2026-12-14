import { t } from './i18n.js';
import { lineStyle } from './line-style.js';

const binary = {
  '+': (a, b) => a + b, '-': (a, b) => a - b,
  '*': (a, b) => a * b, '/': (a, b) => a / b,
  '%': (a, b) => a % b, '^': Math.pow,
};
const priority = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 4 };
const functions = {
  abs: Math.abs, sqrt: Math.sqrt, log: Math.log, log10: Math.log10, exp: Math.exp,
  min: Math.min, max: Math.max, pow: Math.pow,
};

// Expressions support arithmetic and explicit data lookups only. Parse once per chart.
function expression(source) {
  if (!source?.trim()) return null;
  const tokenizer = /\s*(\$\{[^{}]+\}|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|[a-zA-Z_]\w*|\S)/gy;
  const tokens = Array.from(source.matchAll(tokenizer), token => token[1]);
  let index = 0;

  function expect(value) {
    if (tokens[index++] !== value) throw new Error(t('Expected “{0}” in expression', value));
  }

  function primary() {
    const token = tokens[index++];
    if (!token) throw new Error(t('Incomplete expression'));
    if (token === '(') {
      const inner = parse(0);
      expect(')');
      return inner;
    }
    if (token === '+' || token === '-') {
      const operand = parse(3);
      return token === '+' ? operand : context => -operand(context);
    }
    if (Object.hasOwn(functions, token)) {
      const fn = functions[token];
      expect('(');
      const first = parse(0);
      if (fn.length === 1) {
        expect(')');
        return context => fn(first(context));
      }
      expect(',');
      const second = parse(0);
      expect(')');
      return context => fn(first(context), second(context));
    }
    if (token.startsWith('${')) {
      const key = token.slice(2, -1).trim();
      return context => context.field(key);
    }
    if (['x', 'y', 'step', 'wall', 'time'].includes(token)) return context => context[token];
    const constant = Number(token);
    if (!Number.isFinite(constant)) throw new Error(t('Unknown expression term “{0}”', token));
    return () => constant;
  }

  function parse(minimum) {
    let result = primary();
    while (Object.hasOwn(binary, tokens[index]) && priority[tokens[index]] >= minimum) {
      const operator = tokens[index++];
      const fn = binary[operator];
      const left = result;
      const right = parse(priority[operator] + (operator === '^' ? 0 : 1));
      result = context => fn(left(context), right(context));
    }
    return result;
  }

  const result = parse(0);
  if (index < tokens.length) throw new Error(t('Unexpected “{0}” in expression', tokens[index]));
  return result;
}

export function validateSpec(spec) {
  let pattern;
  if (spec.regex) {
    try {
      pattern = new RegExp(spec.regex);
    } catch (error) {
      throw new Error(t('Metric pattern') + ' · ' + error.message);
    }
  }
  return { pattern, calcX: expression(spec.xExpr), calcY: expression(spec.yExpr) };
}

function fieldValue(run, key) {
  if (key.startsWith('config:')) return run.config?.[key.slice(7)];
  if (key === 'tags') return run.tags?.join(', ');
  return run[key];
}

// Use stable group keys for saved folds, and translate only generated labels.
export function groupName(run, groupBy, translate = false) {
  if (!groupBy) return run.displayName ?? run.name;
  if (groupBy === 'all') return translate ? t('All runs') : 'All runs';
  const value = fieldValue(run, groupBy);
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
    if (!styles.has(name)) styles.set(name, {
      count: 0, custom: overrides.has(name) || lineOverrides.has(name),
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

function caption(spec, run, name, key, multiple) {
  if (!spec.legendTemplate) return multiple ? name + ' · ' + key : name;
  return spec.legendTemplate.replace(/\$\{([^{}]+)\}/g, (_, token) => {
    if (token === 'metric') return key;
    if (token === 'name') return name;
    return fieldValue(run, token) ?? '';
  });
}

const axes = { step: 'Step', time: 'Relative time', wall: 'Wall time' };

// Prefix only names that would otherwise select a built-in axis.
export function metricKey(axis) {
  return /^metric:(@auto|step|time|wall)$/.test(axis) ? axis.slice(7) : axis;
}

export function axisKey(spec) {
  if (spec.type === 'histogram' || spec.type === 'bar') return spec.id;
  const expr = spec.xExpr || '';
  // Only a bare y refers to the plotted metric. A named field is shared by panels.
  const usesY = /\by\b/.test(expr.replace(/\$\{[^{}]+\}/g, ' '));
  return JSON.stringify([spec.x, expr, usesY ? [spec.ys, spec.regex || ''] : null]);
}

export function chartKeys(runs, spec) {
  const keys = new Set(spec.ys);
  if (spec.regex) {
    const { pattern } = validateSpec(spec);
    for (const run of runs) {
      for (const key of Object.keys(run.metrics)) if (pattern.test(key)) keys.add(key);
    }
  }
  return [...keys];
}

// A chart has one shared X axis. Never mix steps with another unit on the same scale.
export function resolveAxis(runs, spec) {
  if (spec.x !== '@auto') return spec;
  let axis;
  const keys = chartKeys(runs, spec);
  const relevant = runs.filter(run => keys.some(key => Object.hasOwn(run.metrics, key)));
  for (const run of relevant) {
    const rules = Object.entries(run.axes || {}).sort(([a], [b]) => b.length - a.length);
    for (const key of keys) {
      if (!Object.hasOwn(run.metrics, key)) continue;
      const rule = rules.find(([name]) => name === key) ||
        rules.find(([name]) => name.endsWith('*') && key.startsWith(name.slice(0, -1)));
      if (!rule || rule[1] === key) continue;
      if (axis && axis !== rule[1]) return { ...spec, x: 'step' };
      axis = rule[1];
    }
  }
  if (!axis || !relevant.every(run => Object.hasOwn(run.metrics, axis))) return { ...spec, x: 'step' };
  return { ...spec, x: Object.hasOwn(axes, axis) || axis === '@auto' ? 'metric:' + axis : axis };
}

function configNumber(run, key) {
  const raw = fieldValue(run, key);
  return raw == null || raw === '' ? NaN : Number(raw);
}

function lookupAtStep(run, name, values) {
  // Long metrics are sampled independently. Their retained steps can differ
  // even when the training loop logged all metrics in the same call.
  if (run.sampled?.includes(name)) {
    const at = interpolator(values.map(([x, y]) => ({ x, y })));
    return step => at(step)?.y ?? NaN;
  }
  const exact = new Map(values);
  return step => exact.get(step) ?? NaN;
}

// Summary charts compare latest values even when validation is less frequent.
function coordinates(run, key, spec, expressions) {
  const { calcX, calcY } = expressions;
  const summary = spec.type !== 'line';
  const index = new Map();
  const xKey = metricKey(spec.x);
  let rows = run.metrics[key];
  const constant = !rows && key.startsWith('config:') ? configNumber(run, key) : undefined;
  if (constant != null) {
    rows = run.metrics[xKey] ?? Object.values(run.metrics)[0] ?? [[0, null, null]];
  }
  if (!Array.isArray(rows) || !rows.length) return [];
  const context = {
    field(name) {
      if (name === key) return context.y;
      if (name.startsWith('config:')) return configNumber(run, name);
      const values = run.metrics[name];
      if (!Array.isArray(values)) return NaN;
      if (summary) return values.at(-1)[1];
      if (!index.has(name)) index.set(name, lookupAtStep(run, name, values));
      return index.get(name)(context.step);
    },
  };
  const points = [];
  for (const [step, y, timestamp] of summary ? rows.slice(-1) : rows) {
    context.step = step;
    context.y = constant ?? y;
    context.wall = timestamp ?? NaN;
    context.time = run.start == null ? NaN : context.wall - run.start;
    context.x = Object.hasOwn(axes, spec.x) ? context[spec.x] : context.field(xKey);
    const x = spec.type === 'bar' ? 0 : calcX ? calcX(context) : context.x;
    const value = calcY ? calcY(context) : context.y;
    if (!Number.isFinite(x) || !Number.isFinite(value)) continue;
    const point = { x, y: value };
    if (!summary && constant == null && Number.isFinite(context.time) && context.time >= 0) point.elapsed = context.time;
    points.push(point);
  }
  return points;
}

function smooth(points, method, factor) {
  if (!method || method === 'none' || !factor || points.length < 2) return;
  for (const point of points) point.raw = point.y;
  if (method === 'running' || method === 'gaussian') {
    const width = Math.max(1, Math.round(1 / (1 - factor)));
    const radius = method === 'gaussian' ? width * 3 : width;
    const weights = Array.from({ length: radius + 1 }, (_, d) =>
      method === 'gaussian' ? Math.exp(-0.5 * (d / width) ** 2) : 1);
    for (let i = 0; i < points.length; i++) {
      let sum = 0, weight = 0;
      for (let j = Math.max(0, i - radius); j <= Math.min(points.length - 1, i + radius); j++) {
        const w = weights[Math.abs(i - j)];
        sum += w * points[j].raw;
        weight += w;
      }
      points[i].y = sum / weight;
    }
    return;
  }

  // Decay a normalized EMA by distance along X, not by the number of log calls.
  const spacing = Math.abs(points.at(-1).x - points[0].x) / (points.length - 1);
  let sum = 0, weight = 0, previous = points[0].x;
  for (const point of points) {
    const distance = method === 'twema' && spacing ? Math.abs(point.x - previous) / spacing : 1;
    const decay = factor ** distance;
    sum = sum * decay + point.raw;
    weight = weight * decay + 1;
    point.y = sum / weight;
    previous = point.x;
  }
}

function center(values, method, mean) {
  if (method === 'min') return Math.min(...values);
  if (method === 'max') return Math.max(...values);
  if (method === 'median') {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  }
  return mean ?? values.reduce((sum, v) => sum + v, 0) / values.length;
}

function aggregate(points, spec, x) {
  const values = points.map(p => p.y);
  const mean = center(values, 'mean');
  const y = center(values, spec.aggregate, mean);
  const point = { x, y };
  if (points.some(p => p.raw != null)) point.raw = center(points.map(p => p.raw ?? p.y), spec.aggregate);
  if (spec.range === 'minmax') {
    point.low = Math.min(...values);
    point.high = Math.max(...values);
  } else if (spec.range === 'stddev' || spec.range === 'stderr') {
    const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length;
    const delta = Math.sqrt(spec.range === 'stderr' ? variance / values.length : variance);
    point.low = y - delta;
    point.high = y + delta;
  }
  return point;
}

// Interpolate only inside each run's observed interval. Repeated X values use
// the last report so each run contributes at most one vote to a group.
function interpolator(points) {
  const ordered = [...new Map(points.map(p => [p.x, p])).values()].sort((a, b) => a.x - b.x);
  let next = 0;
  return x => {
    if (next && ordered[next - 1].x >= x) next = 0;
    while (next < ordered.length && ordered[next].x < x) next++;
    const right = ordered[next];
    if (right?.x === x) return right;
    const left = ordered[next - 1];
    if (!left || !right) return;
    const fraction = (x - left.x) / (right.x - left.x);
    const point = { x, y: left.y + fraction * (right.y - left.y) };
    if (left.raw != null) point.raw = left.raw + fraction * (right.raw - left.raw);
    return point;
  };
}

function groupedLine(lines, spec) {
  if (lines.length === 1) return { points: lines[0], sampled: false };
  const xs = new Set();
  for (const line of lines) for (const p of line) xs.add(p.x);
  let axis = [...xs].sort((a, b) => a - b);
  // Spend the group budget on the visible interval, keeping a neighbor on each side.
  const limit = 8192;
  if (axis.length > limit && spec.zoom) {
    const [low, high] = spec.zoom.x;
    const first = axis.findIndex(x => x >= low);
    const last = axis.findLastIndex(x => x <= high);
    axis = axis.slice(Math.max(0, (first < 0 ? axis.length : first) - 1), last + 2);
  }
  const sample = lines.map(interpolator);
  const result = [];
  const count = Math.min(axis.length, limit);
  for (let i = 0; i < count; i++) {
    const x = axis[count === 1 ? 0 : Math.round(i * (axis.length - 1) / (count - 1))];
    const aligned = sample.map(at => at(x)).filter(Boolean);
    result.push(aggregate(aligned, spec, x));
  }
  return { points: result, sampled: count < axis.length };
}

function histogram(runs, spec) {
  const key = spec.ys[0];
  const step = spec.histStep;
  const series = [];
  for (const run of runs) {
    const records = run.histograms?.[key];
    if (!records?.length) continue;
    const entry = step == null ? records.at(-1) : records.findLast(record => record.step <= step);
    if (!entry) continue;
    const points = [];
    for (const [i, y] of entry.counts.entries()) {
      const x0 = entry.edges[i], x1 = entry.edges[i + 1];
      const x = (x0 + x1) / 2;
      if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x0, x1, x, y });
    }
    const name = caption(spec, run, run.displayName ?? run.name, key, false);
    series.push({ name: name + ' · ' + entry.step, color: run.color, runIds: [run.id], points });
  }
  return { type: 'histogram', series, xLabel: key, xKind: 'metric', yLabel: t('Count') };
}

export function buildModel(runs, options, styles) {
  const spec = resolveAxis(runs, { type: 'line', x: 'step', ys: [], ...options });
  if (spec.type === 'histogram') return histogram(runs, spec);
  const expressions = validateSpec(spec);

  const groups = new Map();
  for (const run of runs) {
    const id = spec.groupBy ? groupName(run, spec.groupBy) : run;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(run);
  }

  const keys = chartKeys(runs, spec);
  const series = [];
  let groupSampled = false;
  const factor = Math.max(0, Math.min(0.99, spec.factor ?? 0.7));
  const bar = spec.type === 'bar';
  for (const [slot, [id, members]] of [...groups].entries()) {
    const run = members[0];
    const name = groupName(run, spec.groupBy, true);
    const group = styles?.get(id);
    // A single run grouped by its own name has no separate group control.
    const style = group && !(spec.groupBy === 'name' && group.count === 1 && !group.custom) ? group : run;
    for (const [index, key] of keys.entries()) {
      const lines = [], runIds = [];
      for (const member of members) {
        const points = coordinates(member, key, spec, expressions);
        if (!points.length) continue;
        if (spec.type === 'line') smooth(points, spec.smoothing, factor);
        runIds.push(member.id);
        lines.push(points);
      }
      if (!lines.length) continue;
      let points;
      if (spec.type === 'line') {
        const line = groupedLine(lines, spec);
        points = line.points;
        groupSampled ||= line.sampled;
      } else {
        const latest = lines.map(line => line[0]);
        const x = bar ? slot : center(latest.map(p => p.x), spec.aggregate);
        const point = aggregate(latest, spec, x);
        point.label = name;
        points = [point];
      }
      const entry = { name: caption(spec, run, name, key, keys.length > 1), color: style.color, runIds, points };
      if (spec.type === 'line') entry.lineStyle = lineStyle(style, index);
      if (bar && index) entry.secondary = true;
      series.push(entry);
    }
  }
  const xKind = !spec.xExpr && Object.hasOwn(axes, spec.x) ? spec.x : 'metric';
  const xLabel = spec.xExpr || (axes[xKind] ? t(axes[xKind]) : metricKey(spec.x));
  return {
    type: spec.type, series, groupSampled,
    xKind: bar ? 'category' : xKind,
    xLabel: bar ? (spec.groupBy ? t('Group') : t('Run')) : xLabel,
    yLabel: spec.yExpr || keys.join(', '),
  };
}
