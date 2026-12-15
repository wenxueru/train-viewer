import { bindLabels, t } from '../i18n.js';
import { scaleName, validLimit } from '../charts/axis.js';
import { axisPicker, smoothingStrength } from './controls.js';
import { dismissMenu, icon, navigateMenu } from '../ui.js';
import { validateSpec } from '../charts/series.js';
import { namesOf } from '../workspace.js';

const chartTypes = [
  ['line', 'Line', 'M3 4v16h18 M6 15l5-7 4 4 6-9'],
  ['scatter', 'Scatter', 'M3 4v16h18 M7 13h.6 M11 9h.6 M15 12h.6 M19 5h.6 M18 16h.6'],
  ['bar', 'Bar', 'M3 20h18 M6 20v-9h3v9 M12 20V4h3v16 M18 20v-6h3v6'],
  ['histogram', 'Histogram', 'M2 20h20 M4 20v-6h4v6 M8 20V5h4v15 M12 20V8h4v12 M16 20v-9h4v9'],
];

function scale(axis) {
  return `<div class="pe-segments pe-scale" role="radiogroup" aria-label="${axis} scale">
    ${['Linear', 'Log', 'Sqrt', 'Symlog']
      .map(
        name =>
          `<label><input type="radio" name="${axis.toLowerCase()}Scale" value="${name.toLowerCase()}">${name}</label>`,
      )
      .join('')}
  </div>`;
}

function axisFields(axis) {
  const label = axis.toUpperCase();
  return `<div class="pe-axis">
    <label>${label} label<input name="${axis}Label" placeholder="Auto"></label>
    <label>Min<input name="${axis}Min" aria-label="${label} minimum" type="number" step="any" placeholder="Auto"></label>
    <label>Max<input name="${axis}Max" aria-label="${label} maximum" type="number" step="any" placeholder="Auto"></label>
  </div>`;
}

// Only static markup here. Metric names, configurations, and labels come from log files.
const markup = `
<form autocomplete="off">
  <div class="pe-head">
    <h2 id="pe-heading">Edit panel</h2>
    <button type="button" class="icon" aria-label="Close editor" data-close>${icon('close')}</button>
  </div>
  <div class="pe-fields">
    <div class="pe-segments pe-types" role="radiogroup" aria-label="Chart type">
      ${chartTypes
        .map(
          ([value, name, path]) => `
        <label>
          <input type="radio" name="type" value="${value}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round">
            <path d="${path}"/>
          </svg>
          ${name}
        </label>`,
        )
        .join('')}
    </div>
    <div class="pe-pair">
      <label>Panel title<input name="title" placeholder="Auto" autofocus></label>
      <label>Section<input name="section" list="pe-sections" placeholder="Choose or create a section"></label>
      <datalist id="pe-sections"></datalist>
    </div>
    <div class="pe-pair" data-types="histogram">
      <label>Histogram<select name="histogram"></select></label>
      <label>Step<select name="histStep"></select></label>
    </div>
    <div class="pe-axes">
      <div data-types="line scatter histogram">
        <div class="pe-row">
          <label for="pe-x">X-axis</label>
          ${scale('X')}
        </div>
        <button type="button" id="pe-x" name="x" data-types="line scatter"></button>
      </div>
      <div>
        <div class="pe-row">
          <label for="pe-find">Y-axis</label>
          ${scale('Y')}
          <div class="pe-actions" data-types="line scatter bar">
            <button type="button" aria-expanded="false" aria-controls="pe-regex" title="Match additional metrics by regex" data-regex>Regex</button>
            <button type="button" class="link" data-clear>Clear</button>
          </div>
        </div>
        <div data-types="line scatter bar">
          <div class="pe-picker">
            <div class="pe-chips"></div>
            <input type="search" id="pe-find" placeholder="Find metrics" aria-label="Find metrics" aria-controls="pe-options">
            <div id="pe-options" class="pe-options" hidden></div>
          </div>
          <label id="pe-regex" hidden>Metric regex<input name="regex" spellcheck="false" placeholder="^train/.*loss$"></label>
        </div>
      </div>
    </div>
    <details data-types="line scatter bar" class="pe-expressions">
      <summary><span>Expressions</span><small></small>${icon('down')}</summary>
      <div class="pe-pair">
        <label data-types="line scatter">X expression<input name="xExpr" spellcheck="false" placeholder="x / 1000"></label>
        <label>Y expression<input name="yExpr" spellcheck="false" placeholder="y * 100"></label>
      </div>
      <p>Use x and y for the selected values, or reference fields directly, e.g. <code>\${validation/loss} - \${train/loss}</code>.</p>
    </details>
    <details class="pe-style" data-types="line scatter bar">
      <summary><span>Grouping &amp; smoothing</span><small></small>${icon('down')}</summary>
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
        <label class="pe-check"><input class="switch" type="checkbox" name="raw" checked>Show raw values</label>
      </div>
    </details>
    <details class="pe-limits">
      <summary><span>Axes &amp; legend</span><small></small>${icon('down')}</summary>
      <div data-types="line scatter histogram">${axisFields('x')}</div>
      ${axisFields('y')}
      <div class="pe-pair">
        <label class="pe-check"><input class="switch" type="checkbox" name="ignoreOutliers">Ignore outliers</label>
        <label class="pe-check"><input class="switch" type="checkbox" name="legend" checked>Show legend</label>
      </div>
      <label>Legend template<input name="legendTemplate" spellcheck="false" placeholder="\${name} · \${metric} · \${config:lr}"></label>
    </details>
  </div>
  <div class="pe-footer">
    <span role="alert"></span>
    <button type="button" data-close>Cancel</button>
    <button type="submit" class="primary">Save changes</button>
  </div>
</form>`;

function options(select, values, group) {
  const parent = group ? document.createElement('optgroup') : select;
  if (group) {
    parent.label = group;
    select.append(parent);
  }
  for (const key of values) parent.append(new Option(key, key));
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
  }
  function close() {
    list.hidden = true;
    list.replaceChildren();
  }
  function show() {
    const query = find.value.trim().toLowerCase();
    list.replaceChildren();
    for (const key of available) {
      if (selected.has(key) || !key.toLowerCase().includes(query)) continue;
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.tabIndex = -1;
      choice.textContent = key;
      choice.onclick = () => {
        selected.add(key);
        find.value = '';
        close();
        display();
        find.focus();
      };
      list.append(choice);
    }
    if (!list.childElementCount) list.textContent = query ? t('No matches') : t('No other metrics');
    list.hidden = false;
    list.scrollIntoView({ block: 'nearest' });
  }
  clear.onclick = () => {
    selected.clear();
    display();
  };
  function dismiss(event) {
    if (!list.hidden && event.target !== find && !list.contains(event.target)) close();
  }
  dialog.addEventListener('pointerdown', dismiss);
  dialog.addEventListener('focusin', dismiss);
  find.onclick = find.oninput = show;
  dialog.querySelector('.pe-picker').onkeydown = event => {
    if (event.isComposing || (event.target !== find && !list.contains(event.target))) return;
    if (list.hidden) {
      if (!['Enter', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
      show();
      if (event.key === 'Enter') return event.preventDefault();
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
      find.focus();
    } else {
      navigateMenu(event, list, find);
    }
  };
  display();
  return selected;
}

function readOptions(form, selected, spec) {
  const next = { ...spec };
  delete next.logX;
  delete next.logY;
  for (const field of form.elements) {
    const key = field.name;
    if (!key || key === 'histogram' || (field.type === 'radio' && !field.checked)) continue;
    if (field.type === 'select-one' && spec[key] != null && field.value === String(spec[key])) continue;
    if (field.type === 'checkbox') next[key] = field.checked;
    else if (field.type === 'number' || key === 'histStep')
      next[key] = field.value === '' ? null : Number(field.value);
    else next[key] = field.type === 'text' ? field.value.trim() : field.value;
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
    next.xScale = 'linear';
    next.xMin = next.xMax = null;
  }
  if (next.type !== 'line') next.smoothing = 'none';
  for (const axis of ['x', 'y']) {
    const low = next[axis + 'Min'],
      high = next[axis + 'Max'];
    const name = axis.toUpperCase();
    const scale = next[axis + 'Scale'];
    const badMin = low != null && !validLimit(scale, low);
    const badMax = high != null && (!validLimit(scale, high) || (scale === 'sqrt' && high === 0));
    if (badMin || badMax || (low != null && high != null && low >= high)) {
      form.querySelector('.pe-limits').open = true;
      form.elements[axis + (badMax && !badMin ? 'Max' : 'Min')].focus();
      if (!badMin && !badMax) throw new Error(t('{0} minimum must be below maximum.', name));
      throw new Error(
        scale === 'log'
          ? t('Log {0} limits must be positive.', name)
          : t('Sqrt {0} needs a nonnegative minimum and a positive maximum.', name),
      );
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
  const numeric = configs
    .filter(key =>
      runs.some(r => {
        const value = r.config?.[key];
        return value !== '' && value != null && Number.isFinite(Number(value));
      }),
    )
    .map(key => 'config:' + key);

  if (creating) {
    dialog.querySelector('h2').textContent = t('New panel');
    dialog.querySelector('[type=submit]').textContent = t('Create panel');
  }
  options(dialog.querySelector('datalist'), sections);
  if (configs.length)
    options(
      fields.groupBy,
      configs.map(key => 'config:' + key),
      t('Configuration'),
    );
  const isHistogram = spec.type === 'histogram';
  const originalHistogram = isHistogram ? spec.ys[0] : null;
  if (originalHistogram && !histograms.includes(originalHistogram)) histograms.push(originalHistogram);
  options(fields.histogram, histograms);
  for (const field of form.elements) {
    const value = spec[field.name];
    if (value == null || field.name === 'histStep' || field.type === 'radio') continue;
    if (field.type === 'checkbox') field.checked = value;
    else {
      field.value = value;
      // Preserve saved choices from older views or temporarily absent log fields.
      if (field.type === 'select-one' && field.selectedIndex < 0)
        field.add(new Option(value, value, false, true));
    }
  }
  fields.type.value = spec.type || 'line';
  fields.xScale.value = scaleName(spec, 'x');
  fields.yScale.value = scaleName(spec, 'y');
  axisPicker(fields.x, metrics, { configs: numeric });
  const strength = smoothingStrength(spec.factor);
  dialog.querySelector('.pe-strength').append(strength);
  fields.factor.id = 'pe-factor';
  const selected = picker(dialog, [...metrics, ...numeric], isHistogram ? [] : spec.ys || []);
  if (originalHistogram) fields.histogram.value = originalHistogram;
  fields.histogram.onchange = () => {
    const key = fields.histogram.value;
    const steps = new Set(runs.flatMap(r => r.histograms?.[key]?.map(entry => entry.step) || []));
    // History sampling may have dropped this step since the panel was saved.
    const saved = key === originalHistogram ? spec.histStep : null;
    if (saved != null) steps.add(saved);
    fields.histStep.replaceChildren(new Option(t('Latest'), ''));
    options(
      fields.histStep,
      [...steps].sort((a, b) => b - a),
    );
    fields.histStep.value = saved ?? '';
  };
  fields.histogram.onchange();
  const regex = dialog.querySelector('[data-regex]');
  const regexField = dialog.querySelector('#pe-regex');
  function showRegex(open) {
    regexField.hidden = !open;
    regex.setAttribute('aria-expanded', String(open));
    regex.classList.toggle('active', !!fields.regex.value.trim());
  }
  showRegex(!!spec.regex);
  regex.onclick = () => {
    showRegex(regexField.hidden);
    if (!regexField.hidden) fields.regex.focus();
  };
  const expressions = dialog.querySelector('.pe-expressions small');
  const grouping = dialog.querySelector('.pe-style small');
  const limits = dialog.querySelector('.pe-limits small');
  function summarize() {
    const type = fields.type.value;
    expressions.textContent = [type !== 'bar' && fields.xExpr.value, fields.yExpr.value]
      .filter(Boolean)
      .join(' · ');
    const group = fields.groupBy.value && fields.groupBy.selectedOptions[0].text;
    const method = fields.smoothing.value === 'twema' ? 'TWEMA' : fields.smoothing.selectedOptions[0].text;
    const smooth = !strength.disabled && method + ' ' + fields.factor.value;
    grouping.textContent = [group, smooth].filter(Boolean).join(' · ') || t('None');
    limits.textContent = fields.legend.checked ? t('Legend on') : t('Legend off');
  }
  function update() {
    const type = fields.type.value;
    for (const item of dialog.querySelectorAll('[data-types]')) {
      item.hidden = !item.dataset.types.split(' ').includes(type);
    }
    dialog.querySelector('.pe-style summary span').textContent =
      type === 'line' ? t('Grouping & smoothing') : t('Grouping');
    fields.x.disabled = type === 'histogram' || type === 'bar';
    dialog.querySelector('#pe-find').disabled = type === 'histogram';
    fields.aggregate.disabled = !fields.groupBy.value;
    fields.range.disabled = !fields.groupBy.value || type !== 'line';
    strength.disabled = type !== 'line' || fields.smoothing.value === 'none';
    fields.xMin.disabled = fields.xMax.disabled = type === 'bar';
    fields.legendTemplate.parentElement.hidden = !fields.legend.checked;
    summarize();
  }
  update();
  form.oninput = event => {
    alert.textContent = '';
    if (['type', 'legend', 'groupBy', 'smoothing'].includes(event.target.name)) update();
  };
  dialog.querySelector('.pe-fields').onscroll = dismissMenu;
  for (const section of dialog.querySelectorAll('details')) {
    section.ontoggle = () => {
      if (section.open) section.scrollIntoView({ block: 'nearest' });
      else summarize();
    };
  }
  form.addEventListener(
    'invalid',
    event => {
      const details = event.target.closest('details');
      if (details) details.open = true;
    },
    true,
  );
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
  dialog.onclose = () => {
    dismissMenu();
    dialog.remove();
  };
  document.body.append(dialog);
  dialog.showModal();
}
