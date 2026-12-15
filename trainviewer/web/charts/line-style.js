export const light = ['#3966eb', '#e87b32', '#0d9f87', '#9555db', '#d54d87', '#65882a', '#437a99'];
const dark = ['#739cff', '#ffa45f', '#3ed4b6', '#c291ff', '#ff7eb3', '#b6d075', '#7dc0dc'];

export const patterns = {
  solid: { label: 'Solid', dash: [] },
  dashed: { label: 'Dashed', dash: [6, 3] },
  dotted: { label: 'Dotted', dash: [0.5, 4] },
  dotdash: { label: 'Dash-dot', dash: [8, 4, 0.5, 4] },
  dotdotdash: { label: 'Dash-dot-dot', dash: [8, 4, 0.5, 4, 0.5, 4] },
  points: { label: 'Points' },
};

// Keep point-only marks opt-in so automatic styles always show a continuous trend.
const cycle = Object.keys(patterns).filter(key => key !== 'points');

export function defaultStyle(slot, isDark) {
  const palette = isDark ? dark : light;
  return { color: palette[slot % palette.length], lineCycle: Math.floor(slot / palette.length) };
}

export function lineStyle({ lineStyle, lineCycle = 0 }, metric = 0) {
  return lineStyle || cycle[(lineCycle + metric) % cycle.length];
}

// Use the same dash lengths in the picker, chart legend and hover readout.
export function lineSample(style, color) {
  const pattern = patterns[style];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.classList.add('line-sample');
  svg.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS(svg.namespaceURI, 'line');
  line.setAttribute('x1', '2');
  line.setAttribute('x2', '96%');
  line.setAttribute('y1', '50%');
  line.setAttribute('y2', '50%');
  line.setAttribute('stroke', color);
  line.setAttribute('stroke-width', style === 'points' ? 4 : 2);
  line.setAttribute('stroke-linecap', 'round');
  if (style !== 'solid') line.setAttribute('stroke-dasharray', pattern.dash?.join(' ') ?? '0 8');
  svg.append(line);
  return svg;
}
