import { t } from '../i18n.js';
import { lineSample, patterns } from './line-style.js';
import { axes, elapsedLabel, scaleName } from './axis.js';

function fit(ctx, text, width) {
  if (!text || ctx.measureText(text).width <= width) return text;
  let low = 0,
    high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (ctx.measureText(text.slice(0, mid) + '…').width > width) high = mid - 1;
    else low = mid;
  }
  return text.slice(0, low) + '…';
}

function drawAxes(ctx, scales, model, width, height, colors) {
  const { x, y } = scales;
  const yticks = y.ticks(Math.max(2, Math.floor(height / 34)));
  const labelWidth = Math.max(18, ...yticks.map(v => ctx.measureText(y.format(v)).width));
  const left = labelWidth + 14 + (model.yLabel ? 17 : 0);
  const right = width - 14;
  const top = 9;
  const bottom = height - (model.xLabel ? 42 : 25);
  const px = v => left + x.position(v) * (right - left);
  const py = v => bottom - y.position(v) * (bottom - top);

  ctx.strokeStyle = colors.line;
  ctx.fillStyle = colors.sub;
  ctx.textAlign = 'right';
  ctx.beginPath();
  for (const v of yticks) {
    const h = py(v);
    ctx.fillText(y.format(v), left - 8, h + 4);
    ctx.moveTo(left, h);
    ctx.lineTo(right, h);
  }

  ctx.textAlign = 'center';
  const tickWidth = model.xKind === 'wall' ? 95 : model.type === 'bar' ? 86 : 60;
  const xticks = x.ticks(Math.max(2, Math.floor((right - left) / tickWidth)));
  const space = (right - left) / Math.max(1, xticks.length);
  let previous = -Infinity;
  for (const v of xticks) {
    const w = px(v);
    const label = model.type === 'bar' ? fit(ctx, x.format(v), space - 8) : x.format(v);
    const half = ctx.measureText(label).width / 2;
    const center = Math.max(half, Math.min(w, width - half - 1));
    if (center - half < previous + 6) continue;
    previous = center + half;
    ctx.fillText(label, center, bottom + 17);
    if (model.type !== 'bar') {
      ctx.moveTo(w, top);
      ctx.lineTo(w, bottom);
    }
  }
  ctx.setLineDash([3, 3]);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.fillStyle = colors.label;
  if (model.xLabel) ctx.fillText(fit(ctx, model.xLabel, right - left), (left + right) / 2, height - 7);
  if (model.yLabel) {
    ctx.save();
    ctx.translate(12, (top + bottom) / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(fit(ctx, model.yLabel, bottom - top), 0, 0);
    ctx.restore();
  }
  return {
    left,
    top,
    right,
    bottom,
    px,
    py,
    xValue: position => x.value((position - left) / (right - left)),
    yValue: position => y.value((bottom - position) / (bottom - top)),
    validX: x.valid,
    validY: y.valid,
    formatX: x.readout,
    formatY: y.readout,
  };
}

function band(ctx, points, box, opacity) {
  const ribbon = points.filter(p => box.validY(p.low) && box.validY(p.high) && box.validX(p.x));
  if (!ribbon.length) return;
  ctx.beginPath();
  for (const point of ribbon) ctx.lineTo(box.px(point.x), box.py(point.high));
  for (let i = ribbon.length - 1; i >= 0; i--) ctx.lineTo(box.px(ribbon[i].x), box.py(ribbon[i].low));
  ctx.globalAlpha = 0.16 * opacity;
  ctx.fill();
  ctx.globalAlpha = 1;
}

function dots(ctx, points, key, box, radius) {
  ctx.beginPath();
  for (const point of points) {
    if (!box.validX(point.x) || !box.validY(point[key])) continue;
    const x = box.px(point.x),
      y = box.py(point[key]);
    ctx.moveTo(x + radius, y);
    ctx.arc(x, y, radius, 0, 2 * Math.PI);
  }
  ctx.fill();
}

function stroke(ctx, line, key, box) {
  const { points, lineStyle } = line;
  if (lineStyle === 'points') return dots(ctx, points, key, box, key === 'raw' ? 1 : 2);
  ctx.setLineDash(patterns[lineStyle].dash);
  ctx.beginPath();
  let connected = false,
    count = 0,
    first;
  const isolated = [];
  for (const point of points) {
    if (!box.validX(point.x) || !box.validY(point[key])) {
      if (count === 1) isolated.push(first);
      connected = false;
      count = 0;
      continue;
    }
    const x = box.px(point.x),
      y = box.py(point[key]);
    if (connected) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
    connected = true;
    if (x >= box.left && x <= box.right) {
      first = point;
      count++;
    }
  }
  ctx.stroke();
  if (count === 1) isolated.push(first);
  if (isolated.length) dots(ctx, isolated, key, box, 3);
}

function drawColumns(ctx, model, box, focus) {
  const { px, py, bottom, left } = box;
  const baseline = box.validY(0) ? py(0) : bottom;
  const categories = new Map();
  for (const line of model.series) {
    for (const p of line.points) {
      if (!box.validY(p.y)) continue;
      if (!categories.has(p.x)) categories.set(p.x, []);
      categories.get(p.x).push({ p, line });
    }
  }
  const histogram = model.type === 'histogram';
  for (const [x, entries] of categories) {
    const width = histogram ? 0 : Math.min(72, (Math.abs(px(x + 1) - px(x)) * 0.76) / entries.length);
    for (const [index, { p, line }] of entries.entries()) {
      const start = histogram
        ? box.validX(p.x0)
          ? px(p.x0)
          : left
        : px(x) + (index - entries.length / 2) * width;
      const end = histogram ? px(p.x1) : start + width;
      if (histogram && !(end > start)) continue;
      const gap = end - start > 4 ? 1 : 0;
      ctx.fillStyle = line.color;
      const opacity = focus && !focus.has(line) ? 0.16 : 1;
      ctx.globalAlpha = (histogram ? 0.53 : line.secondary ? 0.58 : 0.9) * opacity;
      ctx.fillRect(start + gap, baseline, end - start - gap, py(p.y) - baseline);
      if (box.validY(p.low) && box.validY(p.high)) {
        ctx.globalAlpha = opacity;
        ctx.strokeStyle = line.color;
        ctx.beginPath();
        ctx.moveTo((start + end) / 2, py(p.low));
        ctx.lineTo((start + end) / 2, py(p.high));
        ctx.stroke();
      }
    }
  }
}

function drawSeries(ctx, model, box, options, focus) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(box.left - 1, box.top - 1, box.right - box.left + 2, box.bottom - box.top + 2);
  ctx.clip();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (model.type === 'bar' || model.type === 'histogram') {
    drawColumns(ctx, model, box, focus);
  } else {
    const ordered = focus ? [...model.series.filter(line => !focus.has(line)), ...focus] : model.series;
    for (const line of ordered) {
      const active = focus?.has(line);
      const opacity = focus && !active ? 0.14 : 1;
      ctx.strokeStyle = ctx.fillStyle = line.color;
      if (model.type === 'scatter') {
        ctx.globalAlpha = 0.83 * opacity;
        dots(ctx, line.points, 'y', box, active ? 6 : 4);
      } else {
        band(ctx, line.points, box, opacity);
        if (options.raw && line.points.some(p => p.raw !== undefined && p.raw !== p.y)) {
          ctx.globalAlpha = 0.19 * opacity;
          ctx.lineWidth = 1;
          stroke(ctx, line, 'raw', box);
        }
        ctx.globalAlpha = opacity;
        ctx.lineWidth = active ? 3 : 1.9;
        stroke(ctx, line, 'y', box);
      }
    }
  }
  ctx.restore();
}

function render(canvas, model, options, focus, previous) {
  const width = canvas.clientWidth,
    height = canvas.clientHeight;
  if (!width || !height) return;
  const ratio = window.devicePixelRatio || 1;
  const pixelWidth = Math.round(width * ratio),
    pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  const css = getComputedStyle(canvas);
  const colors = {
    sub: css.getPropertyValue('--sub'),
    label: css.getPropertyValue('--label'),
    line: css.getPropertyValue('--chart-grid'),
  };
  ctx.font = '11.5px system-ui, sans-serif';
  const scales = previous?.scales ?? axes(model, options);
  if (!scales) {
    ctx.textAlign = 'center';
    ctx.fillStyle = colors.sub;
    const names = [scaleName(options, 'x'), scaleName(options, 'y')];
    const message = options.zoom
      ? t('No points here · Double-click to reset')
      : !model.series.length
        ? t('No matching data for the selected runs and axes.')
        : names.includes('log')
          ? t('No positive values for log scale')
          : names.includes('sqrt')
            ? t('No nonnegative values for sqrt scale')
            : t('No data in range');
    ctx.fillText(message, width / 2, height / 2);
    return;
  }
  const box = drawAxes(ctx, scales, model, width, height, colors);
  box.scales = scales;
  drawSeries(ctx, model, box, options, focus);
  if (model.type === 'line') {
    // The horizontal axis may be an arbitrary metric. Sort only the lookup
    // index and leave the trace in its original recording order.
    box.lookup =
      previous?.lookup ??
      model.series.map(line => {
        const visible = [];
        for (const point of line.points) {
          const x = box.px(point.x);
          if (!(x >= box.left && x <= box.right)) continue;
          const y = box.py(point.y);
          if (y >= box.top && y <= box.bottom) visible.push(point);
          else if (options.raw && box.validY(point.raw)) {
            const raw = box.py(point.raw);
            if (raw >= box.top && raw <= box.bottom)
              visible.push({ x: point.x, y: point.raw, elapsed: point.elapsed });
          }
        }
        return visible.sort((a, b) => a.x - b.x);
      });
  }
  return box;
}

function part(parent, name, type = 'div', text) {
  const node = document.createElement(type);
  node.className = name;
  if (text != null) node.textContent = text;
  parent.append(node);
  return node;
}

// Reuse the scroll container and unchanged keys as new points arrive.
function updateLegend(area, series, previous, sync) {
  const legend = area.querySelector('.chart-legend') ?? part(area, 'chart-legend');
  while (legend.childElementCount > series.length) legend.lastElementChild.remove();
  for (const [i, { name, color, lineStyle, runIds }] of series.entries()) {
    const key = legend.children[i] ?? part(legend, 'chart-key');
    key.onpointerenter = () => sync.highlightRuns(runIds);
    const old = previous[i];
    if (old && old.name === name && old.color === color && old.lineStyle === lineStyle) continue;
    key.replaceChildren();
    if (lineStyle) key.append(lineSample(lineStyle, color));
    else part(key, 'dot', 'i').style.setProperty('--color', color);
    key.title = name;
    key.onpointerleave = () => sync.highlightRuns(null);
    part(key, '', 'span', name);
  }
  if (!series.length) legend.remove();
  return legend.children;
}

function nearX(points, target, box) {
  let lo = 0,
    hi = points.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (points[mid].x <= target) lo = mid + 1;
    else hi = mid;
  }
  const left = points[lo - 1],
    right = points[lo];
  if (!left || !right) return left || right;
  return box.px(target) - box.px(left.x) <= box.px(right.x) - box.px(target) ? left : right;
}

function nearest(model, box, target, pointerY) {
  const hits = [];
  const cursor = box.px(target);
  for (const [index, line] of model.series.entries()) {
    if (box.lookup) {
      const p = nearX(box.lookup[index], target, box);
      if (p) hits.push({ p, line });
      continue;
    }
    let nearest,
      distance = Infinity;
    for (const p of line.points) {
      if (model.type === 'bar' && p.x !== Math.round(target)) continue;
      const histogram = model.type === 'histogram';
      if (histogram && (target < p.x0 || target > p.x1 || box.px(p.x1) <= box.left)) continue;
      const x = histogram ? cursor : box.px(p.x);
      if (!(box.left <= x && x <= box.right)) continue;
      const y = box.py(p.y);
      if (!(box.top <= y && y <= box.bottom)) continue;
      const delta =
        model.type === 'scatter' && pointerY != null
          ? Math.hypot(x - cursor, y - pointerY)
          : Math.abs(x - cursor);
      if (delta < distance) {
        distance = delta;
        nearest = p;
      }
    }
    if (nearest) hits.push({ p: nearest, line, distance });
  }
  if (model.type === 'scatter') return hits.sort((a, b) => a.distance - b.distance).slice(0, 1);
  return hits;
}

function showTip(tip, guide, model, options, box, target, pointerY, focus, details) {
  tip.hidden = guide.hidden = true;
  if (target == null) return;
  const x = box.px(target);
  if (!(x >= box.left && x <= box.right)) return;
  const hits = nearest(model, box, target, pointerY);
  if (!hits.length) return;
  guide.hidden = false;
  guide.style.left = x + 'px';
  guide.style.top = box.top + 'px';
  guide.style.height = box.bottom - box.top + 'px';
  if (model.type === 'line' || model.type === 'scatter') {
    while (guide.childElementCount > hits.length) guide.lastElementChild.remove();
    for (const [i, { p, line }] of hits.entries()) {
      const dot = guide.children[i] || part(guide, 'chart-point');
      dot.style.setProperty('--color', line.color);
      dot.style.left = box.px(p.x) - x - 1 + 'px';
      dot.style.top = box.py(p.y) - box.top + 'px';
    }
  }
  if (details) showReadout(tip, hits, model, options, box, target, pointerY, focus);
}

function showReadout(tip, hits, model, options, box, target, pointerY, focus) {
  if (options.tooltipOrder === 'desc') hits.sort((a, b) => b.p.y - a.p.y);
  if (options.tooltipOrder === 'asc') hits.sort((a, b) => a.p.y - b.p.y);
  if (focus) hits.sort((a, b) => Number(focus.has(b.line)) - Number(focus.has(a.line)));
  const { p } = hits[0];
  const histogram = model.type === 'histogram';
  const common = hits.every(hit => (histogram ? hit.p.x0 === p.x0 && hit.p.x1 === p.x1 : hit.p.x === p.x));
  const label = point =>
    histogram ? box.formatX(point.x0) + ' – ' + box.formatX(point.x1) : box.formatX(point.x);
  const title = common ? label(p) : box.formatX(target);
  const raw = options.raw && hits.some(({ p }) => Number.isFinite(p.raw) && p.raw !== p.y);
  const elapsed = model.xKind !== 'time' && hits.some(({ p }) => Number.isFinite(p.elapsed));
  const stacked = elapsed && (innerWidth < (raw ? 410 : 340) || hits.some(({ p }) => Number.isFinite(p.low)));
  tip.classList.toggle('with-elapsed', elapsed);
  tip.classList.toggle('stacked', stacked);
  tip.replaceChildren();
  const heading = part(tip, 'tip-title');
  if (model.xLabel) part(heading, 'tip-axis', 'span', model.xLabel);
  heading.append([title, raw && t('Smoothed (raw)')].filter(Boolean).join(' · '));
  if (elapsed) part(tip, 'elapsed', 'span', t('Elapsed'));
  // Keep the grid readout between rows. Expanded charts have more room.
  const toolbar = tip.closest('main')?.querySelector('.toolbar');
  const budget = Math.min(innerHeight * 0.4, toolbar ? 112 : 280) - 26;
  const rowHeight = stacked ? 33 : 17;
  const more = hits.length * rowHeight > budget ? 16 : 0;
  const limit = Math.max(1, Math.floor((budget - more) / rowHeight));
  for (const { p, line } of hits.slice(0, limit)) {
    const row = part(tip, 'tiprow');
    if (focus && !focus.has(line)) row.style.opacity = '0.45';
    row.style.setProperty('--color', line.color);
    if (line.lineStyle) row.append(lineSample(line.lineStyle, line.color));
    else part(row, 'dot', 'i');
    part(row, 'name', 'span', line.name + (common ? '' : ' · ' + label(p)));
    const value = part(row, '', 'strong', box.formatY(p.y));
    if (raw && Number.isFinite(p.raw)) part(value, '', 'small', ' (' + box.formatY(p.raw) + ')');
    if (Number.isFinite(p.low) && Number.isFinite(p.high)) {
      part(value, '', 'small', ' [' + box.formatY(p.low) + ' – ' + box.formatY(p.high) + ']');
    }
    if (elapsed) part(row, 'elapsed', 'span', elapsedLabel(p.elapsed));
  }
  if (hits.length > limit) part(tip, '', 'small', t('+{0} more', hits.length - limit));
  tip.hidden = false;
  positionReadout(tip, toolbar, box, box.px(target), pointerY ?? box.py(p.y));
}

function positionReadout(tip, toolbar, box, pointerX, pointerY) {
  const area = tip.parentElement.getBoundingClientRect();
  const header = toolbar?.getBoundingClientRect().bottom ?? 0;
  const top = area.top + box.top,
    bottom = area.top + box.bottom;
  if (bottom <= header || top >= innerHeight) {
    tip.hidden = true;
    return;
  }
  const { width, height } = tip.getBoundingClientRect();
  const x = area.left + pointerX,
    y = area.top + pointerY;
  const above = top - height - 6,
    below = bottom + 6;
  // Don't send the readout to the far edge of a tall or expanded panel.
  const fitsAbove = above >= header + 4 && y - top <= 220;
  const fitsBelow = below + height <= innerHeight - 4 && bottom - y <= 220;
  let left = x - width / 2;
  // Keep the side stable as the pointer crosses the middle of a chart.
  let offset = fitsAbove && (!fitsBelow || top - header >= innerHeight - bottom) ? above : below;
  if (!fitsAbove && !fitsBelow) {
    if (x + width + 16 <= innerWidth || x - width >= 16) {
      left = x + width + 16 <= innerWidth ? x + 10 : x - width - 10;
      offset = y - height / 2;
    } else {
      offset = y - header > innerHeight - y ? y - height - 12 : y + 12;
    }
  }
  tip.style.left = Math.max(8, Math.min(left, innerWidth - width - 8)) + 'px';
  tip.style.top = Math.max(header + 4, Math.min(offset, innerHeight - height - 4)) + 'px';
}

function selection(start, end, singleAxis, box) {
  const x = [Math.min(start.x, end.x), Math.max(start.x, end.x)];
  const y = [Math.min(start.y, end.y), Math.max(start.y, end.y)];
  const both = !singleAxis && y[1] - y[0] >= 3;
  return { x, y: both ? y : [box.top, box.bottom], both };
}

// Keep the expensive traces on the original canvas. Only the guide, tooltip
// and selection rectangle change during pointer interaction.
export function plot(canvas, model, options, onZoom, sync) {
  const area = canvas.parentElement;
  const tip = canvas.nextElementSibling;
  const guide = part(area, 'chart-guide');
  const rect = part(area, 'chart-selection');
  let keys = options.legend ? updateLegend(area, model.series, [], sync) : [];
  let pendingModel;
  function setModel(next) {
    if (options.legend) keys = updateLegend(area, next.series, model.series, sync);
    model = next;
  }
  const lockable = model.type === 'line';
  if (lockable)
    canvas.setAttribute(
      'aria-description',
      t('Click to lock the cursor. Click again or press Esc to release.'),
    );
  let box, start, focus, linkedValue;
  function paint(highlightOnly = false) {
    const ids = sync.highlighted;
    const matches = ids && model.series.filter(line => line.runIds.some(id => ids.has(id)));
    if (highlightOnly && !matches?.length && !focus) return;
    focus = matches?.length ? new Set(matches) : null;
    for (let i = 0; i < keys.length; i++)
      keys[i].classList.toggle('faded', !!focus && !focus.has(model.series[i]));
    box = render(canvas, model, options, focus, highlightOnly ? box : null);
    if (hoverPoint && !start && sync.lockedValue == null) showHover();
    else receive(linkedValue);
  }
  sync.emphasize = () => paint(true);
  tip.hidden = guide.hidden = rect.hidden = true;

  function pointer(event) {
    return {
      x: Math.max(box.left, Math.min(event.offsetX, box.right)),
      y: Math.max(box.top, Math.min(event.offsetY, box.bottom)),
    };
  }
  let hoverFrame, hoverPoint;
  function showHover() {
    if (
      !box ||
      hoverPoint.x < box.left ||
      hoverPoint.x > box.right ||
      hoverPoint.y < box.top ||
      hoverPoint.y > box.bottom
    ) {
      tip.hidden = guide.hidden = true;
      sync.publish(null);
      return;
    }
    const value = box.xValue(hoverPoint.x);
    showTip(tip, guide, model, options, box, value, hoverPoint.y, focus, true);
    sync.publish(value);
  }
  function cancelHover() {
    hoverPoint = null;
    if (hoverFrame == null) return;
    cancelAnimationFrame(hoverFrame);
    hoverFrame = null;
  }
  function clear() {
    cancelHover();
    start = null;
    rect.hidden = true;
    if (pendingModel) {
      if (pendingModel !== model) setModel(pendingModel);
      pendingModel = null;
      paint();
    } else receive(null);
    sync.publish(null);
  }
  function receive(value) {
    linkedValue = value;
    const fixed = sync.lockedValue;
    guide.classList.toggle('locked', fixed != null);
    tip.classList.toggle('locked', fixed != null);
    if (box && !start) showTip(tip, guide, model, options, box, fixed ?? value, null, focus, sync.ownsLock);
    else tip.hidden = guide.hidden = true;
  }
  sync.subscribe(receive);
  sync.onScroll = () => {
    cancelHover();
    if (guide.hidden && linkedValue == null && !sync.ownsLock) return;
    if (sync.ownsLock || sync.lockedValue == null) receive(null);
  };
  canvas.onpointerdown = event => {
    if (event.button !== 0 || !box) return;
    clear();
    canvas.setPointerCapture(event.pointerId);
    start = pointer(event);
    tip.hidden = guide.hidden = true;
  };
  canvas.onpointermove = event => {
    if (!box) return;
    const end = pointer(event);
    if (start) {
      const { x, y } = selection(start, end, event.shiftKey, box);
      rect.hidden = false;
      rect.style.left = x[0] + 'px';
      rect.style.top = y[0] + 'px';
      rect.style.width = x[1] - x[0] + 'px';
      rect.style.height = y[1] - y[0] + 'px';
      return;
    }
    if (sync.lockedValue != null) return;
    if (end.x !== event.offsetX || end.y !== event.offsetY) return clear();
    hoverPoint = end;
    hoverFrame ??= requestAnimationFrame(() => {
      hoverFrame = null;
      if (canvas.isConnected && !start && sync.lockedValue == null) showHover();
    });
  };
  canvas.onpointerup = event => {
    if (!start) return;
    const end = pointer(event);
    const clicked = Math.abs(end.y - start.y) < 5 && end.x === event.offsetX && end.y === event.offsetY;
    const { x, y, both } = selection(start, end, event.shiftKey, box);
    if (x[1] - x[0] < 5) {
      const value = box.xValue(end.x);
      clear();
      if (lockable && clicked) {
        sync.toggle(value);
      }
      return;
    }
    const zoom = { x: x.map(box.xValue) };
    if (both) zoom.y = [box.yValue(y[1]), box.yValue(y[0])];
    clear();
    onZoom(zoom);
  };
  canvas.onpointercancel = canvas.onpointerleave = clear;
  canvas.ondblclick = () => {
    clear();
    onZoom(null);
  };
  return next => {
    // Keep the pointer's coordinate system fixed until the drag ends.
    if (start) {
      pendingModel = next ?? pendingModel ?? model;
      return;
    }
    if (next && next !== model) setModel(next);
    paint();
  };
}
