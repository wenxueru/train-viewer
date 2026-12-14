import { locale } from './i18n.js';
const formatter = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 5 });
export const number = n => Number.isFinite(n) ? formatter.format(n) : '—';

function metricFormat(precision, decimal = number) {
  return value => {
    const magnitude = Math.abs(value);
    if (magnitude > 0 && (magnitude < 0.001 || magnitude >= 1e6)) {
      return value.toExponential(precision - 1).replace(/\.?0+e/, 'e');
    }
    return decimal(value);
  };
}

const compact = metricFormat(3);
const readout = metricFormat(5);

// Keep adjacent ticks distinct when zooming into a large step number
// or a metric with little variation relative to its magnitude.
function numericLabels(low, high) {
  const magnitude = Math.max(Math.abs(low), Math.abs(high));
  const digits = Math.ceil(Math.log10(magnitude / (high - low))) + 2;
  if (digits <= 3) return { format: compact, readout };
  if (digits <= 5) return { format: readout, readout };
  const precision = Math.min(15, digits);
  const decimal = new Intl.NumberFormat('en-US', { maximumSignificantDigits: precision });
  const format = metricFormat(precision, decimal.format);
  return { format, readout: format };
}

function timeLabel(value) {
  const seconds = Math.abs(value);
  if (seconds < 60) return seconds && seconds < 1 ? compact(value * 1000) + 'ms' : compact(value) + 's';
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const parts = [hours && hours + 'h', minutes % 60 && minutes % 60 + 'm', seconds % 60 && compact(seconds % 60) + 's'];
  return (value < 0 ? '−' : '') + parts.filter(Boolean).join(' ');
}

export function elapsedLabel(seconds) {
  if (!Number.isFinite(seconds)) return '—';
  if (seconds < 1) return timeLabel(Math.round(seconds * 1000) / 1000);
  if (seconds < 3600) return timeLabel(Math.floor(seconds));
  const days = Math.floor(seconds / 86400);
  const remainder = Math.floor(seconds % 86400 / 60) * 60;
  return [days && days + 'd', remainder && timeLabel(remainder)].filter(Boolean).join(' ');
}

function wallLabel(span) {
  const options = span >= 86400 ? { month: 'short', day: 'numeric' } : {};
  if (span < 7 * 86400) Object.assign(options, { hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  if (span < 600) options.second = '2-digit';
  if (span < 5) options.fractionalSecondDigits = 3;
  const date = new Intl.DateTimeFormat(locale, options);
  return seconds => Math.abs(seconds) <= 8.64e12 ? date.format(seconds * 1000) : compact(seconds);
}

const identity = n => n;
const scales = {
  linear: { transform: identity, inverse: identity, valid: Number.isFinite },
  log: { transform: Math.log10, inverse: n => 10 ** n, valid: n => Number.isFinite(n) && n > 0 },
  sqrt: { transform: Math.sqrt, inverse: n => n * n, valid: n => Number.isFinite(n) && n >= 0 },
  symlog: {
    transform: n => Math.sign(n) * Math.log1p(Math.abs(n)),
    inverse: n => Math.sign(n) * Math.expm1(Math.abs(n)),
    valid: Number.isFinite,
  },
};

export function scaleName(options, axis) {
  const name = options[axis + 'Scale'];
  if (Object.hasOwn(scales, name)) return name;
  return options['log' + axis.toUpperCase()] ? 'log' : 'linear';
}

export function validLimit(scale, value) {
  return scales[scale].valid(value);
}

function ticks(low, high, desired, scale) {
  if (scale === scales.symlog && high - low >= Math.LN10) {
    // Mirror decades around zero. Include ±1 when the central gap has room.
    const spacing = (high - low) / (Math.LN10 * desired);
    const stride = Math.max(1, Math.round(spacing));
    const crossesZero = low <= 0 && high >= 0;
    const values = crossesZero ? [0] : [];
    const limit = Math.max(-low, high);
    const first = crossesZero && spacing > 0.6 ? stride : 0;
    for (let i = first; i * Math.LN10 <= limit; i += stride) {
      const tick = 10 ** i;
      const position = scale.transform(tick);
      if (-position >= low && -position <= high) values.unshift(-tick);
      if (position >= low && position <= high) values.push(tick);
    }
    if (values.length >= 2) return values;
  }
  if (scale === scales.log && high - low >= 1) {
    const interval = Math.max(1, Math.ceil((high - low) / desired));
    const values = [];
    for (let i = Math.ceil(low); i <= high; i += interval) values.push(10 ** i);
    return values;
  }
  // Short log windows are easier to read with round ticks in data units.
  if (scale === scales.log || scale === scales.symlog) {
    low = scale.inverse(low);
    high = scale.inverse(high);
    scale = scales.linear;
  }
  const spacing = (high - low) / desired;
  const base = 10 ** Math.floor(Math.log10(spacing));
  const step = [1, 2, 2.5, 5, 10].find(n => n * base >= spacing) * base;
  const start = Math.ceil(low / step - 1e-9);
  const values = [];
  for (let i = 0; i <= desired + 1; i++) {
    const value = (start + i) * step;
    if (value > high + step * 1e-9) break;
    values.push(scale.inverse(value));
  }
  return values;
}

function extent(values, trim, includeZero) {
  if (trim && values.length >= 20) {
    values.sort((a, b) => a - b);
    const skip = Math.floor(0.05 * values.length);
    values = values.slice(skip, values.length - skip);
  }
  let low = includeZero ? 0 : Infinity;
  let high = includeZero ? 0 : -Infinity;
  for (const value of values) {
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return [low, high];
}

// Use transformed coordinates only inside the scale. Zoom, synchronized
// crosshairs and tooltips always carry data values, including on log axes.
function axis(values, { scale, min, max, pad, trim, includeZero }) {
  const { transform, inverse, valid } = scale;
  const [dataMin, dataMax] = extent(values, trim, includeZero && valid(0));
  const start = min ?? dataMin, end = max ?? dataMax;
  if (!valid(start) || !valid(end)) return;
  let low = transform(start), high = transform(end);
  if (low === high) {
    const width = scale === scales.log ? 0.5 : Math.min(1, Math.abs(low) * 0.1 || 1);
    if (min == null) low -= width;
    if (max == null) high += width;
  }
  if (!(high > low) || !Number.isFinite(high - low)) return;
  const margin = (high - low) * pad;
  if (min == null && !(includeZero && low === 0)) low -= margin;
  if (max == null && !(includeZero && high === 0)) high += margin;
  if (scale === scales.sqrt) low = Math.max(0, low);
  if (high <= low) return;
  // Inverting an unchanged endpoint can round inward and exclude the sample on zoom.
  const left = low === transform(start) ? start : inverse(low);
  const right = high === transform(end) ? end : inverse(high);
  return {
    ...numericLabels(left, right),
    valid,
    ticks: desired => ticks(low, high, desired, scale),
    position: v => (transform(v) - low) / (high - low),
    value: fraction => fraction === 0 ? left : fraction === 1 ? right : inverse(low + (high - low) * fraction),
  };
}

export function axes(model, options) {
  const { type, xKind, series } = model;
  const { zoom, raw, ignoreOutliers } = options;
  const category = type === 'bar' || xKind === 'category';
  const xScale = category ? scales.linear : scales[scaleName(options, 'x')];
  const yScale = scales[scaleName(options, 'y')];
  // A linked zoom can cross the lower bound of this panel's scale.
  let min = zoom?.x?.[0] ?? options.xMin;
  if (xScale === scales.log && min <= 0) min = undefined;
  if (xScale === scales.sqrt && min < 0) min = 0;
  const max = zoom?.x?.[1] ?? options.xMax;
  const xs = [], ys = [], labels = new Map();
  for (const line of series) {
    for (const p of line.points) {
      const showRaw = raw && yScale.valid(p.raw);
      if (!yScale.valid(p.y) && !showRaw) continue;
      let x0 = p.x, x1 = p.x;
      if (category) {
        x0 -= 0.5;
        x1 += 0.5;
      } else if (type === 'histogram') {
        // A bin can straddle zero even when its center is outside the scale.
        x1 = p.x1;
        if (!xScale.valid(x1)) continue;
        x0 = p.x0;
        if (xScale === scales.sqrt) x0 = Math.max(0, x0);
        if (xScale === scales.log && x0 <= 0) x0 = min ?? x1 / 10;
        if (x1 <= x0 || (min != null && x1 <= min) || (max != null && x0 >= max)) continue;
      } else if (!xScale.valid(p.x)) continue;
      if (min != null && x1 < min || max != null && x0 > max) continue;
      if (category) labels.set(p.x, p.label ?? line.name);
      xs.push(x0, x1);
      if (yScale.valid(p.y)) ys.push(p.y);
      if (showRaw) ys.push(p.raw);
      if (yScale.valid(p.low)) ys.push(p.low);
      if (yScale.valid(p.high)) ys.push(p.high);
    }
  }
  if (!xs.length) return;
  // A linked interval ending at zero can contain just the zero sample.
  const zeroOnly = xScale === scales.sqrt && max === 0 && zoom?.x?.[0] < 0;
  const x = axis(xs, { scale: xScale, min, max: zeroOnly ? undefined : max, pad: type === 'scatter' ? 0.05 : 0 });
  const y = axis(ys, {
    scale: yScale, min: zoom?.y?.[0] ?? options.yMin, max: zoom?.y?.[1] ?? options.yMax,
    trim: ignoreOutliers, includeZero: category || type === 'histogram', pad: 0.06,
  });
  if (!x || !y) return;
  if (category) {
    const positions = [...labels.keys()].sort((a, b) => a - b);
    x.ticks = desired => positions.filter((_, i) => i % Math.ceil(positions.length / desired) === 0);
    x.format = x.readout = v => labels.get(v);
  } else if (xKind === 'wall') x.format = x.readout = wallLabel(x.value(1) - x.value(0));
  else if (xKind === 'time') x.format = x.readout = timeLabel;
  return { x, y };
}
