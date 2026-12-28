import { locale, t } from '../i18n.js';
import { button, element as node } from '../ui.js';

function control(title, path, action) {
  const button = node('button', 'icon');
  button.title = title;
  button.setAttribute('aria-label', title);
  button.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    path +
    '"/></svg>';
  button.onclick = action;
  return button;
}

function timeline(name, select) {
  const root = node('div', 'media-timeline');
  const previous = control(t('Previous step'), 'M15 5l-7 7 7 7', () => move(-1));
  const next = control(t('Next step'), 'M9 5l7 7-7 7', () => move(1));
  const slider = node('input', '');
  slider.type = 'range';
  slider.min = 0;
  slider.setAttribute('aria-label', t('{0} step', name));
  const current = node('span', 'media-step');
  const latest = node('button', 'link', t('Latest'));
  latest.title = t('Follow the latest step');
  latest.onclick = () => select(null);
  root.append(previous, current, next, slider, latest);

  let steps = [];
  slider.oninput = () => select(steps[slider.valueAsNumber]);
  function move(delta) {
    const value = steps[slider.valueAsNumber + delta];
    if (value != null) select(value);
  }
  function update(ticks, step) {
    steps = ticks;
    const index =
      step == null
        ? ticks.length - 1
        : Math.max(
            0,
            ticks.findLastIndex(t => t <= step),
          );
    slider.max = ticks.length - 1;
    slider.value = index;
    slider.disabled = ticks.length === 1;
    const value = ticks[index];
    current.textContent = t('Step {0}', value.toLocaleString(locale));
    slider.setAttribute('aria-valuetext', current.textContent);
    previous.disabled = index === 0;
    next.disabled = index === ticks.length - 1;
    latest.disabled = step == null;
    return value;
  }
  return { root, move, update };
}

async function pointCloud(host, url, style, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error(t('Missing point cloud'));
  const data = await response.json();
  if (signal.aborted) return;
  const points = data.points ?? data;
  const samples = [];
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  const stride = Math.max(1, Math.ceil(points.length / 30000));
  for (let i = 0; i < points.length; i += stride) {
    const point = points[i];
    if (!Array.isArray(point) || point.length < 3 || !point.slice(0, 3).every(Number.isFinite)) continue;
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], point[axis]);
      max[axis] = Math.max(max[axis], point[axis]);
    }
    const rgb = point.slice(3, 6);
    let tint;
    if (rgb.length === 3 && rgb.every(Number.isFinite)) {
      const unit = Math.max(...rgb) <= 1 ? 255 : 1;
      tint = 'rgb(' + rgb.map(v => Math.round(v * unit)).join(',') + ')';
    }
    samples.push({ xyz: point.slice(0, 3), tint });
  }
  if (!samples.length) throw new Error(t('Empty point cloud'));
  const center = min.map((v, i) => (v + max[i]) / 2);
  const diameter = Math.hypot(...max.map((v, i) => v - min[i])) || 1;
  for (const sample of samples) {
    sample.xyz = sample.xyz.map((v, i) => (v - center[i]) / diameter);
  }

  const canvas = node('canvas', 'media-cloud');
  canvas.title = t('Drag to rotate · Scroll to zoom · Double-click to reset');
  canvas.setAttribute('aria-label', canvas.title);
  host.replaceChildren(canvas);
  const ctx = canvas.getContext('2d');
  let yaw = 0,
    pitch = 0,
    zoom = 1;
  let pending;
  function redraw() {
    pending ??= requestAnimationFrame(draw);
  }
  function draw() {
    pending = null;
    const dpi = window.devicePixelRatio || 1;
    const width = Math.round(canvas.clientWidth * dpi);
    const height = Math.round(canvas.clientHeight * dpi);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    ctx.clearRect(0, 0, width, height);
    const scale = Math.min(width, height) * 0.95 * zoom;
    const c = Math.cos(yaw),
      s = Math.sin(yaw);
    const a = Math.cos(pitch),
      b = Math.sin(pitch);
    for (const {
      xyz: [x, y, z],
      tint,
    } of samples) {
      const u = c * x + s * z;
      const v = a * y - b * (c * z - s * x);
      ctx.fillStyle = tint ?? style.color;
      ctx.fillRect(width / 2 + u * scale, height / 2 - v * scale, dpi * 2, dpi * 2);
    }
  }
  style.redraw = redraw;
  const resize = new ResizeObserver(redraw);
  resize.observe(canvas);
  signal.addEventListener(
    'abort',
    () => {
      style.redraw = null;
      resize.disconnect();
      cancelAnimationFrame(pending);
    },
    { once: true },
  );
  canvas.onpointerdown = event => canvas.setPointerCapture(event.pointerId);
  canvas.onpointermove = event => {
    if (!canvas.hasPointerCapture(event.pointerId)) return;
    yaw += event.movementX * 0.01;
    pitch += event.movementY * 0.01;
    redraw();
  };
  canvas.onwheel = event => {
    event.preventDefault();
    zoom = Math.min(15, Math.max(0.25, zoom * Math.exp(-event.deltaY * 0.002)));
    redraw();
  };
  canvas.ondblclick = () => {
    yaw = pitch = 0;
    zoom = 1;
    redraw();
  };
}

function mediaCard(run, tag, expand) {
  const card = node('article', 'card media-card');
  const heading = node('div', 'cardtop');
  const dot = node('span', 'dot');
  const style = {};
  const title = node('span', 'title', run.displayName);
  title.title = run.id;
  const stamp = node('span', 'media-stamp');
  const host = node('div', 'media-frame');
  heading.append(dot, title, stamp);
  if (expand) {
    heading.append(button('expand', t('Expand {0}', run.displayName), expand));
  }
  card.append(heading, host);
  let active = null;
  let request;
  function clear() {
    request?.abort();
    const player = host.querySelector('audio,video,img');
    if (player) {
      player.onerror = null;
      player.pause?.();
      player.removeAttribute('src');
      player.load?.();
    }
    host.replaceChildren();
  }

  function update({ history, run }, target) {
    if (style.color !== run.color) {
      style.color = run.color;
      dot.style.setProperty('--color', run.color);
      style.redraw?.();
    }
    // Keep sparse runs aligned without displaying frames from the future.
    const frame = history.findLast(item => item.step <= target);
    const url =
      frame &&
      'api/media?' +
        new URLSearchParams({
          id: run.id,
          tag,
          index: frame.index,
          step: frame.step,
        });
    if (active === url) return;
    clear();
    active = url;
    stamp.textContent = frame ? t('Step {0}', frame.step.toLocaleString(locale)) : '';
    if (!frame) {
      host.append(node('span', '', t('No frame yet')));
      return;
    }
    const failed = error => {
      if (active === url && error.name !== 'AbortError') {
        host.replaceChildren(node('span', '', t('Media unavailable')));
        active = null;
      }
    };
    if (frame.kind === 'pointcloud') {
      request = new AbortController();
      pointCloud(host, url, style, request.signal).catch(failed);
      return;
    }
    const player = frame.kind === 'video' || frame.kind === 'audio';
    const el = node(player ? frame.kind : 'img', '');
    if (player) {
      el.controls = true;
      el.preload = 'metadata';
    } else {
      el.loading = 'lazy';
      el.alt = tag + ' · ' + run.displayName;
      if (expand) {
        el.onclick = expand;
        el.className = 'media-expand';
      }
    }
    el.onerror = failed;
    el.src = url;
    host.append(el);
  }
  return { card, update, clear };
}

function collect(runs, query) {
  const groups = new Map();
  const filter = query.trim().toLowerCase();
  for (const run of runs) {
    for (const [tag, records] of Object.entries(run.media ?? {})) {
      if (!records.length || !tag.toLowerCase().includes(filter)) continue;
      if (!groups.has(tag)) groups.set(tag, []);
      const history = records.map((frame, index) => ({ ...frame, index })).sort((a, b) => a.step - b.step);
      groups.get(tag).push({ run, history });
    }
  }
  return groups;
}

function stepsOf(tracks) {
  const steps = new Set();
  for (const { history } of tracks) for (const frame of history) steps.add(frame.step);
  return [...steps].sort((a, b) => a - b);
}

export function renderMedia(container, runs, query, state, onChange) {
  let groups = collect(runs, query);
  if (!groups.size) {
    const empty = node('div', 'empty');
    if (!runs.length)
      empty.append(node('h2', '', t('No runs selected')), t('Select a run to view its media.'));
    else if (query) empty.append(node('h2', '', t('No matching media')), t('Try another tag.'));
    else
      empty.append(
        node('h2', '', t('No media logged')),
        t('Images, video, audio and point clouds appear here when logged.'),
      );
    container.append(empty);
    return;
  }

  const settings = (state.media ??= {});
  const sync = node('input', '');
  sync.type = 'checkbox';
  sync.checked = settings.sync ?? true;
  const syncLabel = node('label', 'media-sync');
  syncLabel.append(sync, t('Sync steps'));
  const shared = timeline(t('All media'), step => select(null, step));
  const toolbar = node('div', 'media-controls');
  toolbar.append(syncLabel, shared.root);
  container.append(toolbar);
  const panels = new Map();
  let selected;
  let allTicks;
  let zoom;

  function select(id, step) {
    if (sync.checked) settings.step = step;
    else settings.steps = { ...settings.steps, [id]: step };
    draw();
    onChange('save');
  }

  function expand(id) {
    const { tag, index, view: preview } = panels.get(id);
    preview.card.querySelector('audio,video')?.pause();
    const { run } = groups.get(tag)[index];
    const dialog = node('dialog', 'media-dialog');
    const top = node('div', 'media-heading');
    top.append(
      node('h2', '', tag),
      button('close', t('Close'), () => dialog.close()),
    );
    const view = mediaCard(run, tag);
    const bar = timeline(tag, step => select(id, step));
    zoom = { dialog, view, bar, id };
    dialog.append(top, view.card, bar.root);
    dialog.onclose = () => {
      view.clear();
      dialog.remove();
      if (zoom?.dialog === dialog) zoom = null;
    };
    dialog.onclick = event => {
      if (event.target === dialog) dialog.close();
    };
    container.append(dialog);
    dialog.showModal();
    draw();
  }

  for (const [tag, tracks] of groups) {
    const section = node('div', 'media-section');
    const top = node('div', 'media-heading');
    top.append(node('h2', '', tag));
    const grid = node('div', 'media-grid');
    tracks.forEach(({ run }, index) => {
      const id = JSON.stringify([run.id, tag]);
      selected ??= id;
      const bar = timeline(run.displayName + ' · ' + tag, step => select(id, step));
      const view = mediaCard(run, tag, () => expand(id));
      view.card.append(bar.root);
      view.card.onpointerenter = () => {
        selected = id;
      };
      view.card.addEventListener('focusin', () => {
        selected = id;
      });
      grid.append(view.card);
      panels.set(id, { tag, index, view, bar });
    });
    section.append(top, grid);
    container.append(section);
  }

  function draw() {
    shared.root.hidden = !sync.checked;
    const common = shared.update(allTicks, settings.step);
    for (const [id, panel] of panels) {
      panel.bar.root.hidden = sync.checked;
      const local = settings.steps?.[id];
      const target = sync.checked ? common : panel.bar.update(panel.ticks, local);
      const track = groups.get(panel.tag)[panel.index];
      panel.view.update(track, target);
      if (zoom?.id === id) {
        zoom.view.update(track, target);
        zoom.bar.update(sync.checked ? allTicks : panel.ticks, sync.checked ? settings.step : local);
      }
    }
  }

  function refresh() {
    allTicks = stepsOf([...groups.values()].flat());
    for (const panel of panels.values()) panel.ticks = stepsOf([groups.get(panel.tag)[panel.index]]);
    draw();
  }
  sync.onchange = () => {
    if (sync.checked) settings.step = settings.steps?.[selected] ?? null;
    else settings.steps = Object.fromEntries([...panels.keys()].map(id => [id, settings.step ?? null]));
    draw();
    onChange('save');
  };
  function keyboard(event) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (event.target.closest('aside,input,textarea,select,video,audio,[contenteditable]')) return;
    if (document.querySelector('dialog[open]') && !zoom) return;
    const bar = zoom?.bar ?? (sync.checked ? shared : panels.get(selected).bar);
    event.preventDefault();
    bar.move(event.key === 'ArrowLeft' ? -1 : 1);
  }
  document.addEventListener('keydown', keyboard);
  refresh();

  function cleanup() {
    document.removeEventListener('keydown', keyboard);
    zoom?.dialog.close();
    for (const panel of panels.values()) panel.view.clear();
  }
  // Keep playback, point-cloud orientation and an open detail view across live scalar updates.
  cleanup.update = (nextRuns, nextQuery, nextState) => {
    if (nextQuery !== query || nextState !== state) return false;
    const next = collect(nextRuns, query);
    if (next.size !== groups.size) return false;
    for (const [tag, tracks] of groups) {
      const updated = next.get(tag);
      if (updated?.length !== tracks.length) return false;
      if (
        tracks.some(({ run }, i) => {
          const other = updated[i].run;
          return run.id !== other.id || run.displayName !== other.displayName;
        })
      )
        return false;
    }
    groups = next;
    refresh();
    return true;
  };
  return cleanup;
}
