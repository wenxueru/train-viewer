import { locale } from './i18n.js';
const formatter = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 5 });
export const number = n => Number.isFinite(n) ? formatter.format(n) : '—';

function compact(n) {
  if (n !== 0 && (Math.abs(n) < 0.001 || Math.abs(n) >= 1e6)) {
    return n.toExponential(2).replace(/\.?0+e/, 'e');
  }
  return number(n);
}

// Keep adjacent ticks distinct when zooming into a large step number
// or a metric with little variation relative to its magnitude.
function numericLabel(low, high) {
  const magnitude = Math.max(Math.abs(low), Math.abs(high));
  const digits = Math.ceil(Math.log10(magnitude / (high - low))) + 2;
  if (digits <= 3) return compact;
  const precision = Math.min(15, Math.max(5, digits));
  if (magnitude < 0.001 || magnitude >= 1e10) return v => v.toExponential(precision - 1);
  return new Intl.NumberFormat('en-US', { maximumSignificantDigits: precision }).format;
}

function timeLabel(value) {
  const seconds = Math.abs(value);
  if (seconds < 60) return seconds && seconds < 1 ? compact(value * 1000) + 'ms' : compact(value) + 's';
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const parts = [hours && hours + 'h', minutes % 60 && minutes % 60 + 'm', seconds % 60 && compact(seconds % 60) + 's'];
  return (value < 0 ? '−' : '') + parts.filter(Boolean).join(' ');
}

function wallLabel(span) {
  const options = span >= 86400 ? { month: 'short', day: 'numeric' } : {};
  if (span < 7 * 86400) Object.assign(options, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  if (span < 600) options.second = '2-digit';
  if (span < 5) options.fractionalSecondDigits = 3;
  const date = new Intl.DateTimeFormat(locale, options);
  return seconds => Math.abs(seconds) <= 8.64e12 ? date.format(seconds * 1000) : compact(seconds);
}

function ticks(low, high, desired, log) {
  if (log && high - low >= 1) {
    const interval = Math.max(1, Math.ceil((high - low) / desired));
    const values = [];
    for (let i = Math.ceil(low); i <= high; i += interval) values.push(10 ** i);
    return values;
  }
  if (log) {
    low = 10 ** low;
    high = 10 ** high;
  }
  const spacing = (high - low) / desired;
  const base = 10 ** Math.floor(Math.log10(spacing));
  const step = [1, 2, 2.5, 5, 10].find(n => n * base >= spacing) * base;
  const start = Math.ceil(low / step - 1e-9);
  const values = [];
  for (let i = 0; i <= desired + 1; i++) {
    const value = (start + i) * step;
    if (value > high + step * 1e-9) break;
    values.push(value);
  }
  return values;
}

function extent(values, log, trim, includeZero) {
  if (trim && values.length >= 20) {
    values.sort((a, b) => a - b);
    const skip = Math.floor(0.05 * values.length);
    values = values.slice(skip, values.length - skip);
  }
  let low = includeZero && !log ? 0 : Infinity;
  let high = includeZero && !log ? 0 : -Infinity;
  for (const value of values) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return [low, high];
}

// Use transformed coordinates only inside the scale. Zoom, synchronized
// crosshairs and tooltips always carry data values, including on log axes.
function axis(values, { log, min, max, pad, trim, includeZero }) {
  const transform = log ? Math.log10 : n => n;
  const inverse = log ? n => 10 ** n : n => n;
  let [low, high] = extent(values, log, trim, includeZero);
  if (min != null) low = min;
  if (max != null) high = max;
  if (log && low <= 0) return;
  low = transform(low);
  high = transform(high);
  if (low === high) {
    const width = log ? 0.5 : Math.min(1, Math.abs(low) * 0.1 || 1);
    if (min == null) low -= width;
    if (max == null) high += width;
  }
  if (!(high > low) || !Number.isFinite(high - low)) return;
  const margin = (high - low) * pad;
  if (min == null && !(includeZero && low === 0)) low -= margin;
  if (max == null && !(includeZero && high === 0)) high += margin;
  const format = numericLabel(inverse(low), inverse(high));
  return {
    format, readout: format === compact ? number : format,
    ticks: desired => ticks(low, high, desired, log),
    position: v => (transform(v) - low) / (high - low),
    value: fraction => inverse(low + (high - low) * fraction),
  };
}

export function valid(n, log) {
  return Number.isFinite(n) && (!log || n > 0);
}

export function axes(model, options) {
  const { type, xKind, series } = model;
  const { zoom, logY, raw, ignoreOutliers } = options;
  const category = type === 'bar' || xKind === 'category';
  const logX = options.logX && !category;
  const min = zoom?.x?.[0] ?? options.xMin;
  const max = zoom?.x?.[1] ?? options.xMax;
  const xs = [], ys = [], labels = new Map();
  for (const line of series) {
    for (const p of line.points) {
      if (!valid(p.x, logX) || !valid(p.y, logY)) continue;
      const x0 = category ? p.x - 0.5 : valid(p.x0, logX) ? p.x0 : p.x;
      const x1 = category ? p.x + 0.5 : p.x1 ?? p.x;
      if (min != null && x1 < min || max != null && x0 > max) continue;
      if (category) labels.set(p.x, p.label ?? line.name);
      xs.push(x0, x1);
      ys.push(p.y);
      if (raw && valid(p.raw, logY)) ys.push(p.raw);
      if (valid(p.low, logY)) ys.push(p.low);
      if (valid(p.high, logY)) ys.push(p.high);
    }
  }
  if (!xs.length) return;
  const x = axis(xs, { log: logX, min, max, pad: type === 'scatter' ? 0.05 : 0 });
  const y = axis(ys, {
    log: logY, min: zoom?.y?.[0] ?? options.yMin, max: zoom?.y?.[1] ?? options.yMax,
    trim: ignoreOutliers, includeZero: category || type === 'histogram', pad: 0.06,
  });
  if (!x || !y) return;
  if (category) {
    const positions = [...labels.keys()].sort((a, b) => a - b);
    x.ticks = desired => positions.filter((_, i) => i % Math.ceil(positions.length / desired) === 0);
    x.format = v => labels.get(v);
  } else if (xKind === 'wall') x.format = wallLabel(x.value(1) - x.value(0));
  else if (xKind === 'time') x.format = timeLabel;
  return { x, y };
}
