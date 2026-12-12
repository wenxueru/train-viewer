import { t } from './i18n.js';
export const $ = selector => document.querySelector(selector);
const icons = {
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20M12 11v6M12 7v.5',
  palette: 'M12 2a10 10 0 1 0 0 20c2 0 3-1 2-3s0-4 3-4h1a4 4 0 0 0 4-4c0-5-5-9-10-9z M7 10h.6M11 6.5h.6M16 8h.6M6.5 15H7',
  group: 'M3 7l9-4 9 4-9 4zM3 12l9 4 9-4M3 17l9 4 9-4',
  sort: 'M5 4v16m-3-3 3 3 3-3M11 5h10M11 11h7M11 17h4',
  filter: 'M3 5h18M6 12h12M10 19h4',
  pin: 'M8 3h8l-1 7 4 4v1H5v-1l4-4zM12 15v7',
  plus: 'M12 5v14M5 12h14',
  layers: 'M12 3 2 8l10 5 10-5z M2 12l10 5 10-5M2 16l10 5 10-5',
  dots: 'M5 11a1 1 0 1 0 .01 0M12 11a1 1 0 1 0 .01 0M19 11a1 1 0 1 0 .01 0',
  drag: 'M9 5h.2m5.8 0h.2M9 12h.2m5.8 0h.2M9 19h.2m5.8 0h.2',
  edit: 'M4 16L16 4q1-1 2 0l2 2q1 1 0 2L8 20l-5 1zM14 6l4 4',
  check: 'M4 12l5 5L20 6',
  panel: 'M3 4h18v16H3z M10 4v16',
  folder: 'M2 6q0-2 2-2h5l3 3h8q2 0 2 2v9q0 2-2 2H4q-2 0-2-2z',
  refresh: 'M20 10a8 8 0 1 0-1 7 M20 4v6h-6',
  moon: 'M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z',
  sun: 'M12 7a5 5 0 1 0 .01 0 M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1m0-14-1 1M6 18l-1 1',
  search: 'M10 3a7 7 0 1 0 .01 0 M15 15l6 6',
  sliders: 'M3 7h4m6 0h8M3 17h8m6 0h4M13 7a3 3 0 1 1-6 0 3 3 0 0 1 6 0M17 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  reset: 'M4 10a8 8 0 1 1 1 7 M4 4v6h6',
  terminal: 'M4 5l7 7-7 7M12 19h8',
  chart: 'M3 3v17h18 M7 14l4-5 4 3 6-8',
  table: 'M3 4h18v16H3zM3 10h18M3 15h18M10 4v16',
  image: 'M3 4h18v16H3zM3 17l5-5 3 3 4-5 6 7 M8 7a1 1 0 1 0 .01 0',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  down: 'M5 9l7 7 7-7',
  expand: 'M9 4H4v5M15 4h5v5M4 15v5h5M20 15v5h-5',
  close: 'M5 5l14 14M19 5 5 19'
};
export const icon = name => '<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + icons[name] + '"/></svg>';
export function element(tag, className = '', text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
export function button(symbol, title, action) {
  const node = element('button', 'icon');
  node.title = title;
  node.setAttribute('aria-label', title);
  node.innerHTML = icon(symbol);
  node.onclick = action;
  return node;
}

let anchor;
function dismiss() {
  $('#menu').hidden = true;
  anchor = null;
}
export function initUI() {
  for (const node of document.querySelectorAll('[data-icon]')) node.innerHTML = icon(node.dataset.icon);
  const menu = $('#menu');
  document.addEventListener('pointerdown', event => {
    if (!menu.contains(event.target) && !anchor?.contains(event.target)) dismiss();
  });
  document.addEventListener('keydown', event => {
    if (menu.hidden) return;
    if (event.key === 'Escape') {
      anchor?.focus();
      dismiss();
    }
  });
  window.addEventListener('resize', dismiss);
  $('main').addEventListener('scroll', dismiss);
}

export function popup(node, items) {
  if (anchor === node) return dismiss();
  const menu = $('#menu');
  anchor = node;
  menu.replaceChildren();
  for (const entry of items) {
    if (!entry) continue;
    if (typeof entry === 'string') {
      menu.append(element('div', 'menu-heading', entry));
      continue;
    }
    const [title, fn, checked] = entry;
    const item = element('button', '', title);
    item.setAttribute('role', 'menuitem');
    if (checked) {
      item.classList.add('selected');
      const check = element('span', '');
      check.innerHTML = icon('check');
      item.append(check);
    }
    item.onclick = () => {
      dismiss();
      fn();
    };
    menu.append(item);
  }
  menu.hidden = false;
  const box = node.getBoundingClientRect();
  menu.style.left = Math.max(6, Math.min(box.right, innerWidth - 8) - menu.offsetWidth) + 'px';
  menu.style.top = Math.max(6, Math.min(box.bottom + 5, innerHeight - menu.offsetHeight - 8)) + 'px';
  menu.querySelector('button')?.focus({ preventScroll: true });
}

export function promptAction(title, confirm, field, save) {
  const dialog = $('#action');
  $('#fields').replaceChildren(field);
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('button[type=submit]').textContent = confirm;
  for (const cancel of dialog.querySelectorAll('.heading > button, .actions > button[type=button]')) cancel.onclick = () => dialog.close();
  dialog.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (save() !== false) dialog.close();
  };
  dialog.showModal();
  dialog.querySelector('input,select')?.focus();
}

export function askName(title, initial, existing, save) {
  const field = element('input', 'name-field');
  field.value = initial;
  field.required = true;
  field.maxLength = 100;
  field.placeholder = t('Name');
  field.setAttribute('aria-label', title);
  field.oninput = () => field.setCustomValidity('');
  promptAction(title, t('Save'), field, () => {
    const name = field.value.trim();
    if (!name || existing.includes(name)) {
      field.setCustomValidity(name ? t('This name is already in use.') : t('Enter a name.'));
      field.reportValidity();
      return false;
    }
    save(name);
  });
  field.select();
}

export function empty(title, message) {
  const node = element('div', 'empty');
  node.append(element('h2', '', title), message);
  $('#content').append(node);
}

export const defaults = {
  x: '@auto', smoothing: 'twema', factor: 0.7, raw: true,
  aggregate: 'mean', range: 'stddev', legend: false, ignoreOutliers: false,
  syncHover: true, syncZoom: true, tooltipOrder: 'runs',
};

export function controls(container, values, keys, onChange, targets = {}) {
  container.replaceChildren();
  for (const target of Object.values(targets)) target.replaceChildren();
  function row(title, control, target = container) {
    const label = element('label', 'row', title);
    label.append(control);
    target.append(label);
  }
  function select(key, title, options) {
    const input = element('select', '');
    input.name = key;
    if (key === 'smoothing') input.title = t('TWEMA uses the distance between adjacent X values to weight each update.');
    for (const [value, label] of options) input.add(new Option(label, value));
    if (![...input.options].some(o => o.value === values[key])) input.add(new Option(values[key]));
    input.value = values[key];
    input.onchange = () => {
      values[key] = input.value;
      if (key === 'smoothing') updateStrength();
      if (key === 'x') input.title = input.selectedOptions[0].text;
      onChange(key, input.value);
    };
    if (key === 'x') {
      input.setAttribute('aria-label', t('X-axis'));
      input.title = input.selectedOptions[0].text;
    }
    row(title, input, targets[key]);
  }
  function toggle(key, title) {
    const input = element('input', 'switch');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.name = key;
    input.checked = values[key];
    input.onchange = () => {
      values[key] = input.checked;
      onChange(key, input.checked);
    };
    row(title, input);
  }
  if (values.groupBy) {
    select('aggregate', t('Aggregate'), [['mean',t('Mean')],['median',t('Median')],['min',t('Min')],['max',t('Max')]]);
    select('range', t('Shading'), [['stddev',t('Std dev')],['stderr',t('Std error')],['minmax',t('Min / max')],['none',t('None')]]);
  }
  const axes = [['@auto',t('Auto')],['step',t('Step')],['time',t('Relative time')],['wall',t('Wall time')]];
  select('x', targets.x ? 'X' : t('X-axis'), axes.concat(keys.map(k => [axes.some(a => a[0] === k) ? 'metric:' + k : k,k])));
  select('smoothing', t('Smoothing'), [['twema','TWEMA'],['ema','EMA'],['running',t('Running average')],['gaussian',t('Gaussian')],['none',t('None')]]);
  const strength = element('label','strength');
  const slider = element('input','');
  slider.type = 'range';
  slider.setAttribute('aria-label',t('Smoothing strength'));
  slider.min = 0;
  slider.max = 0.99;
  slider.step = 0.01;
  slider.value = values.factor;
  const output = element('output','',Number(values.factor).toFixed(2));
  slider.oninput = () => {
    output.value = Number(slider.value).toFixed(2);
    values.factor = Number(slider.value);
    onChange('factor', values.factor);
  };
  strength.append(slider,output);
  function updateStrength() {
    slider.disabled = values.smoothing === 'none';
    output.value = slider.disabled ? t('Off') : Number(slider.value).toFixed(2);
    strength.title = slider.disabled ? t('Enable smoothing') : t('Smoothing strength');
  }
  updateStrength();
  (targets.smoothing || container).append(strength);
  select('tooltipOrder', t('Tooltip order'), [['runs',t('Run order')],['desc',t('Highest first')],['asc',t('Lowest first')]]);
  toggle('raw',t('Show raw values'));
  toggle('legend',t('Show legends'));
  toggle('ignoreOutliers',t('Ignore outliers'));
  if (targets.x) {
    toggle('syncHover',t('Sync hover'));
    toggle('syncZoom',t('Sync zoom'));
  }
}
