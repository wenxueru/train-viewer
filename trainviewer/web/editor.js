import { bindLabels, t } from './i18n.js';
import { smoothingStrength } from './ui.js';
import { validateSpec } from './series.js';
import { namesOf } from './workspace.js';

const chartTypes = [
  ['line', 'Line', 'M3 4v16h18 M6 15l5-7 4 4 6-9'],
  ['scatter', 'Scatter', 'M3 4v16h18 M7 13h.6 M11 9h.6 M15 12h.6 M19 5h.6 M18 16h.6'],
  ['bar', 'Bar', 'M3 20h18 M6 20v-9h3v9 M12 20V4h3v16 M18 20v-6h3v6'],
  ['histogram', 'Histogram', 'M2 20h20 M4 20v-6h4v6 M8 20V5h4v15 M12 20V8h4v12 M16 20v-9h4v9'],
];

function axisFields(axis) {
  const label = axis.toUpperCase();
  return `<div class="pe-axis">
    <label>${label} label<input name="${axis}Label" placeholder="Auto"></label>
    <label>Min<input name="${axis}Min" aria-label="${label} minimum" type="number" step="any" placeholder="Auto"></label>
    <label>Max<input name="${axis}Max" aria-label="${label} maximum" type="number" step="any" placeholder="Auto"></label>
    <label class="pe-check"><input type="checkbox" name="log${label}" aria-label="Log ${label}">Log</label>
  </div>`;
}

// Only static markup here. Metric names, configurations, and labels come from log files.
const markup = `
<form autocomplete="off">
  <div class="pe-head">
    <h2 id="pe-heading">Edit panel</h2>
    <button type="button" class="icon" aria-label="Close editor" data-close>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <path d="M6 6l12 12M18 6 6 18"/>
      </svg>
    </button>
  </div>
  <div class="pe-fields">
    <div class="pe-types" role="radiogroup" aria-label="Chart type">
      ${chartTypes.map(([value, name, path]) => `
        <label>
          <input type="radio" name="type" value="${value}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">
            <path d="${path}"/>
          </svg>
          ${name}
        </label>`).join('')}
    </div>
    <div class="pe-pair">
      <label>Panel title<input name="title" placeholder="Auto" autofocus></label>
      <label>Section<input name="section" list="pe-sections" placeholder="Choose or create a section"></label>
      <datalist id="pe-sections"></datalist>
    </div>
    <div data-types="line scatter">
      <label>X-axis<select name="x">
        <option value="@auto">Auto</option>
        <option value="step">Step</option>
        <option value="time">Relative time</option>
        <option value="wall">Wall time</option>
      </select></label>
    </div>
    <div class="pe-pair" data-types="histogram">
      <label>Histogram<select name="histogram"></select></label>
      <label>Step<select name="histStep"></select></label>
    </div>
    <div class="pe-ys" data-types="line scatter bar">
      <div class="pe-row">
        <label for="pe-find">Y-axis</label>
        <button type="button" class="link" data-clear>Clear</button>
      </div>
      <div class="pe-picker">
        <div class="pe-chips"></div>
        <input type="search" id="pe-find" placeholder="Find metrics" aria-label="Find metrics">
        <div class="pe-options"></div>
      </div>
      <details class="pe-regex">
        <summary>Match additional metrics by regex</summary>
        <input name="regex" spellcheck="false" aria-label="Metric regex" placeholder="^train/.*loss$">
      </details>
    </div>
    <details data-types="line scatter bar" class="pe-expressions">
      <summary>Expressions</summary>
      <div class="pe-pair">
        <label data-types="line scatter">X expression<input name="xExpr" spellcheck="false" placeholder="x / 1000"></label>
        <label>Y expression<input name="yExpr" spellcheck="false" placeholder="y * 100"></label>
      </div>
      <p>Use x and y for the selected values, or reference fields directly, e.g. <code>\${validation/loss} - \${train/loss}</code>.</p>
    </details>
    <details class="pe-style" data-types="line scatter bar">
      <summary>Grouping &amp; smoothing</summary>
      <div class="pe-triple">
        <label>Group by<select name="groupBy">
          <option value="">None</option><option value="all">All runs</option>
          <option value="name">Run name</option><option value="group">Group</option>
          <option value="tags">Tags</option><option value="host">Host</option>
          <option value="state">State</option><option value="format">Source</option>
        </select></label>
        <label>Aggregate<select name="aggregate">
          <option value="mean">Mean</option><option value="median">Median</option>
          <option value="min">Minimum</option><option value="max">Maximum</option>
        </select></label>
        <label>Shaded range<select name="range">
          <option value="none">None</option><option value="stddev">Std. deviation</option>
          <option value="stderr">Std. error</option><option value="minmax">Min / max</option>
        </select></label>
      </div>
      <div class="pe-triple" data-types="line">
        <label>Smoothing<select name="smoothing">
          <option value="none">None</option><option value="twema">Time-weighted EMA</option>
          <option value="ema">EMA</option><option value="gaussian">Gaussian</option>
          <option value="running">Running average</option>
        </select></label>
        <div class="pe-strength"><label for="pe-factor">Strength</label></div>
        <label class="pe-check"><input type="checkbox" name="raw" checked>Show raw values</label>
      </div>
    </details>
    <details>
      <summary>Axes &amp; legend</summary>
      <div data-types="line scatter histogram">${axisFields('x')}</div>
      ${axisFields('y')}
      <div class="pe-pair">
        <label class="pe-check"><input type="checkbox" name="ignoreOutliers">Ignore outliers</label>
        <label class="pe-check"><input type="checkbox" name="legend" checked>Show legend</label>
      </div>
      <label data-types="line scatter bar">Legend template<input name="legendTemplate" spellcheck="false" placeholder="\${name} · \${metric} · \${config:lr}"></label>
    </details>
  </div>
  <div class="pe-footer">
    <span role="alert"></span>
    <button type="button" data-close>Cancel</button>
    <button type="submit">Save changes</button>
  </div>
</form>`;

function options(select, values, group, reserved = []) {
  const parent = group ? document.createElement('optgroup') : select;
  if (group) {
    parent.label = group;
    select.append(parent);
  }
  for (const key of values) parent.append(new Option(key, reserved.includes(key) ? 'metric:' + key : key));
}

function picker(dialog, keys, initial) {
  const chips = dialog.querySelector('.pe-chips');
  const list = dialog.querySelector('.pe-options');
  const find = dialog.querySelector('#pe-find');
  const selected = new Set(initial);
  const available = [...new Set([...keys, ...initial])];
  const clear = dialog.querySelector('[data-clear]');

  function display() {
    clear.hidden = !selected.size;
    chips.replaceChildren();
    for (const key of selected) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.title = t('Remove {0}', key);
      chip.textContent = key + ' ×';
      chip.onclick = () => {
        selected.delete(key);
        display();
      };
      chips.append(chip);
    }
    const query = find.value.trim().toLowerCase();
    list.replaceChildren();
    for (const key of available) {
      if (selected.has(key) || !key.toLowerCase().includes(query)) continue;
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.textContent = key;
      choice.onclick = () => {
        selected.add(key);
        find.value = '';
        display();
        find.focus();
      };
      list.append(choice);
    }
    if (!list.childElementCount) list.textContent = query ? t('No matches') : t('No other metrics');
  }
  clear.onclick = () => {
    selected.clear();
    display();
  };
  find.oninput = display;
  find.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      list.firstElementChild?.click();
    }
  };
  display();
  return selected;
}

function readOptions(form, selected, spec) {
  const next = { ...spec };
  for (const field of form.elements) {
    const key = field.name;
    if (!key || key === 'histogram' || (field.type === 'radio' && !field.checked)) continue;
    if (field.type === 'checkbox') next[key] = field.checked;
    else if (field.type === 'number' || key === 'histStep') next[key] = field.value === '' ? null : Number(field.value);
    else next[key] = field.tagName === 'SELECT' ? field.value : field.value.trim();
  }
  if (next.type === 'histogram') {
    const key = form.elements.histogram.value;
    if (!key) throw new Error(t('Select a logged histogram.'));
    next.ys = [key];
    next.regex = next.xExpr = next.yExpr = next.groupBy = '';
  } else {
    next.ys = [...selected];
    delete next.histStep;
    if (!next.ys.length && !next.regex) throw new Error(t('Choose a Y metric or enter a regex.'));
  }
  if (next.type === 'bar') {
    next.xExpr = '';
    next.logX = false;
    next.xMin = next.xMax = null;
  }
  if (next.type !== 'line') next.smoothing = 'none';
  for (const axis of ['x', 'y']) {
    const low = next[axis + 'Min'], high = next[axis + 'Max'];
    const name = axis.toUpperCase();
    if (low != null && high != null && low >= high) throw new Error(t('{0} minimum must be below maximum.', name));
    if (next['log' + name] && [low, high].some(v => v != null && v <= 0)) {
      throw new Error(t('Log {0} limits must be positive.', name));
    }
  }
  validateSpec(next);
  return next;
}

export function editPanel({ spec, runs, sections, onSave, creating = false }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'panel-editor';
  dialog.setAttribute('aria-labelledby', 'pe-heading');
  dialog.innerHTML = markup;
  bindLabels(dialog)();
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const alert = dialog.querySelector('[role=alert]');
  const metrics = namesOf(runs, 'metrics');
  const histograms = namesOf(runs, 'histograms');
  const configs = namesOf(runs, 'config');
  const numeric = configs.filter(key => runs.some(r => {
    const value = r.config?.[key];
    return value !== '' && value != null && Number.isFinite(Number(value));
  })).map(key => 'config:' + key);

  if (creating) {
    dialog.querySelector('h2').textContent = t('New panel');
    dialog.querySelector('[type=submit]').textContent = t('Create panel');
  }
  options(dialog.querySelector('datalist'), sections);
  if (metrics.length) options(fields.x, metrics, t('Metrics'), ['@auto', 'step', 'time', 'wall']);
  if (numeric.length) options(fields.x, numeric, t('Configuration'));
  if (configs.length) options(fields.groupBy, configs.map(key => 'config:' + key), t('Configuration'));
  options(fields.histogram, histograms);
  for (const key of ['x', 'groupBy']) {
    if (spec[key] && ![...fields[key].options].some(choice => choice.value === spec[key])) {
      options(fields[key], [spec[key]]);
    }
  }
  for (const field of form.elements) {
    const value = spec[field.name];
    if (value == null || field.type === 'radio') continue;
    if (field.type === 'checkbox') field.checked = value;
    else field.value = value;
  }
  const strength = smoothingStrength(spec.factor);
  dialog.querySelector('.pe-strength').append(strength);
  fields.factor.id = 'pe-factor';
  fields.type.value = spec.type || 'line';
  const isHistogram = spec.type === 'histogram';
  const selected = picker(dialog, [...metrics, ...numeric], isHistogram ? [] : spec.ys || []);
  if (isHistogram && spec.ys?.length) fields.histogram.value = spec.ys[0];
  fields.histogram.onchange = () => {
    const history = runs.flatMap(r => r.histograms?.[fields.histogram.value] || []);
    const steps = [...new Set(history.map(entry => entry.step))].sort((a, b) => b - a);
    fields.histStep.replaceChildren(new Option(t('Latest'), ''));
    options(fields.histStep, steps);
  };
  fields.histogram.onchange();
  if (spec.histStep != null) fields.histStep.value = String(spec.histStep);
  dialog.querySelector('.pe-regex').open = !!spec.regex;
  dialog.querySelector('.pe-expressions').open = !!(spec.xExpr || spec.yExpr);
  function update() {
    const type = fields.type.value;
    for (const item of dialog.querySelectorAll('[data-types]')) {
      item.hidden = !item.dataset.types.split(' ').includes(type);
    }
    dialog.querySelector('.pe-style summary').textContent = type === 'line' ? t('Grouping & smoothing') : t('Grouping');
    fields.aggregate.disabled = !fields.groupBy.value;
    fields.range.disabled = !fields.groupBy.value || type !== 'line';
    strength.disabled = type !== 'line' || fields.smoothing.value === 'none';
    fields.xMin.disabled = fields.xMax.disabled = type === 'bar';
    fields.legendTemplate.disabled = !fields.legend.checked;
    alert.textContent = '';
  }
  update();
  form.oninput = update;
  form.addEventListener('invalid', event => {
    const details = event.target.closest('details');
    if (details) details.open = true;
  }, true);
  for (const button of dialog.querySelectorAll('[data-close]')) button.onclick = () => dialog.close();
  form.onsubmit = event => {
    event.preventDefault();
    try {
      const next = readOptions(form, selected, spec);
      onSave(next);
      dialog.close();
    } catch (error) {
      alert.textContent = error.message;
    }
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
