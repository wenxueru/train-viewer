import { t } from '../i18n.js';
import { choiceMenu, element, icon } from '../ui.js';

export const defaults = {
  x: '@auto',
  smoothing: 'twema',
  factor: 0.7,
  raw: true,
  aggregate: 'mean',
  range: 'stddev',
  legend: false,
  ignoreOutliers: false,
  syncHover: true,
  syncZoom: true,
  tooltipOrder: 'runs',
};

export function smoothingStrength(value, onChange) {
  const group = element('fieldset', 'strength');
  const slider = element('input');
  const number = element('input');
  slider.type = 'range';
  number.type = 'number';
  number.name = 'factor';
  number.inputMode = 'decimal';
  for (const input of [slider, number]) {
    input.min = 0;
    input.max = 0.99;
    input.step = 0.01;
    input.setAttribute('aria-label', t('Smoothing strength'));
  }
  slider.value = value ?? defaults.factor;
  function format() {
    number.value = slider.valueAsNumber.toFixed(2);
  }
  format();
  slider.oninput = () => {
    format();
    onChange?.(slider.valueAsNumber);
  };
  function syncNumber() {
    slider.value = number.value;
    onChange?.(slider.valueAsNumber);
  }
  number.onfocus = () => number.select();
  number.oninput = () => {
    if (number.value && number.validity.valid) syncNumber();
  };
  number.onblur = () => {
    // Let the range round and clamp only once typing is complete.
    if (number.value && !number.validity.valid) syncNumber();
    format();
  };
  number.onkeydown = event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      number.blur();
    }
  };
  const off = element('output', '', t('Off'));
  off.title = t('Enable smoothing');
  group.append(slider, number, off);
  return group;
}

function axisChoices(keys) {
  const axes = [
    ['@auto', t('Auto')],
    ['step', t('Step')],
    ['time', t('Relative time')],
    ['wall', t('Wall time')],
  ];
  const metrics = keys.map(key => [axes.some(([id]) => id === key) ? 'metric:' + key : key, key]);
  return [axes, metrics];
}

export function axisPicker(trigger, keys, { configs = [], width, onChange } = {}) {
  const [axes, metrics] = axisChoices(keys);
  const sections = [
    [t('X-axis'), axes],
    [t('Metrics'), metrics],
    [t('Configuration'), configs.map(key => [key, key])],
  ];
  const label = element('span');
  trigger.setAttribute('aria-haspopup', 'menu');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.append(label);
  trigger.insertAdjacentHTML('beforeend', icon('down'));
  function show(value, text) {
    trigger.value = value;
    label.textContent = trigger.title = text;
    trigger.setAttribute('aria-label', t('X-axis') + ' · ' + text);
  }
  const value = trigger.value || '@auto';
  const selected = axes.find(([id]) => id === value) || metrics.find(([id]) => id === value);
  show(value, selected?.[1] ?? value);
  trigger.onclick = () =>
    choiceMenu(
      trigger,
      sections,
      trigger.value,
      (value, text) => {
        trigger.focus({ preventScroll: true });
        if (trigger.value === value) return;
        show(value, text);
        onChange?.(value);
      },
      { search: t('Search X-axis options'), width: width ?? trigger.offsetWidth + 'px' },
    );
}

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
    if (key === 'smoothing')
      input.title = t('TWEMA uses the distance between adjacent X values to weight each update.');
    for (const [value, label] of options) input.add(new Option(label, value));
    if (![...input.options].some(o => o.value === values[key])) input.add(new Option(values[key]));
    input.value = values[key];
    input.onchange = () => {
      values[key] = input.value;
      if (key === 'smoothing') strength.disabled = input.value === 'none';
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
    select('aggregate', t('Aggregate'), [
      ['mean', t('Mean')],
      ['median', t('Median')],
      ['min', t('Min')],
      ['max', t('Max')],
    ]);
    select('range', t('Shading'), [
      ['stddev', t('Std dev')],
      ['stderr', t('Std error')],
      ['minmax', t('Min / max')],
      ['none', t('None')],
    ]);
  }
  if (targets.x) {
    const trigger = element('button');
    trigger.value = values.x;
    axisPicker(trigger, keys, { width: '380px', onChange: value => onChange('x', value) });
    row('X', trigger, targets.x);
  } else {
    select('x', t('X-axis'), axisChoices(keys).flat());
  }
  select('smoothing', t('Smoothing'), [
    ['twema', 'TWEMA'],
    ['ema', 'EMA'],
    ['running', t('Running average')],
    ['gaussian', t('Gaussian')],
    ['none', t('None')],
  ]);
  const strength = smoothingStrength(values.factor, factor => {
    values.factor = factor;
    onChange('factor', factor);
  });
  strength.disabled = values.smoothing === 'none';
  (targets.smoothing || container).append(strength);
  select('tooltipOrder', t('Tooltip order'), [
    ['runs', t('Run order')],
    ['desc', t('Highest first')],
    ['asc', t('Lowest first')],
  ]);
  toggle('raw', t('Show raw values'));
  toggle('legend', t('Show legends'));
  toggle('ignoreOutliers', t('Ignore outliers'));
  if (targets.x) {
    toggle('syncHover', t('Sync hover'));
    toggle('syncZoom', t('Sync zoom'));
  }
}
