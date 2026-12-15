import { element as el, icon as svgIcon } from '../ui.js';
import { t } from '../i18n.js';
import { light, patterns, lineStyle, lineSample } from '../charts/line-style.js';
import { collator, fieldValue, format, matcher, metadata, missing, operators } from './model.js';

export function icon(name) {
  const wrap = el('span', 'run-symbol');
  wrap.innerHTML = svgIcon(name);
  return wrap;
}

export function button(label, action, symbol, cls = 'icon') {
  const node = el('button', cls);
  node.type = 'button';
  node.title = label;
  node.setAttribute('aria-label', label);
  node.append(symbol ? icon(symbol) : label);
  node.onclick = action;
  return node;
}

const presets = [...light, '#41a5f5', '#f2b134', '#21bdc5', '#ba83ff', '#ec5252', '#63bd68', '#8492a6'];

export function styleButton(name, style, group, save) {
  const { color } = style;
  const title = group
    ? t('Change group color and line style for {0}', name)
    : t('Change run color and line style for {0}', name);
  const trigger = button(title, open, null, 'color-dot');
  trigger.replaceChildren();
  trigger.style.setProperty('--color', color);
  trigger.setAttribute('aria-haspopup', 'dialog');

  function open(event) {
    event.preventDefault();
    const current = trigger.popoverTargetElement;
    if (current) return current.hidePopover();
    const form = el('form', 'palette');
    form.popover = 'auto';
    form.setAttribute('role', 'dialog');
    form.setAttribute('aria-label', title);
    const heading = el('div', 'heading');
    const reset = button(t('Reset color'), () => commit(null), null, 'link');
    heading.append(el('strong', '', group ? t('Group color') : t('Run color')), reset);
    const grid = el('div', 'swatches');
    for (const value of presets) {
      const swatch = button(value.toUpperCase(), () => commit(value), null, 'swatch');
      swatch.replaceChildren();
      swatch.style.setProperty('--color', value);
      grid.append(swatch);
    }

    const custom = el('div', 'custom-color');
    const picker = input(t('Custom color'), color, 'color');
    picker.title = t('Custom color');
    const hex = input(t('Hex color'), color.toUpperCase());
    hex.autocomplete = 'off';
    hex.spellcheck = false;
    const apply = el('button', 'primary', t('Apply'));
    apply.type = 'submit';
    custom.append(picker, hex, apply);
    const lineHeading = el('div', 'heading line-heading');
    const auto = button(t('Auto'), () => commit(null, 'lineStyle'), null, 'link');
    auto.setAttribute('aria-pressed', !style.lineStyle);
    lineHeading.append(
      el('strong', '', t('Line style')),
      el('span', 'line-name', t(patterns[lineStyle(style)].label)),
      auto,
    );
    const lines = el('div', 'line-choices');
    for (const [key, pattern] of Object.entries(patterns)) {
      const option = button(t(pattern.label), () => commit(key, 'lineStyle'), null, 'line-option');
      option.setAttribute('aria-pressed', lineStyle(style) === key);
      option.replaceChildren(lineSample(key, color));
      lines.append(option);
    }
    form.append(heading, grid, custom, lineHeading, lines);
    function sync() {
      let value = hex.value.trim().replace(/^#/, '').toLowerCase();
      if (value.length === 3) value = value.replace(/./g, '$&$&');
      const valid = /^[0-9a-f]{6}$/.test(value);
      hex.setCustomValidity(valid ? '' : t('Enter a hex color such as #3366FF.'));
      if (valid) picker.value = '#' + value;
      for (const [index, swatch] of [...grid.children].entries()) {
        swatch.setAttribute('aria-pressed', valid && picker.value === presets[index]);
      }
    }
    picker.oninput = () => {
      hex.value = picker.value.toUpperCase();
      sync();
    };
    hex.oninput = sync;
    sync();
    function commit(value, field = 'color') {
      form.hidePopover();
      save(field, value);
    }
    form.onsubmit = event => {
      event.preventDefault();
      commit(picker.value);
    };
    // A pending scroll from bringing the trigger into view can fire after opening.
    const list = trigger.closest('#runs');
    const initialScroll = list.scrollTop;
    function dismissOnScroll() {
      if (list.scrollTop !== initialScroll) form.hidePopover();
    }
    list.addEventListener('scroll', dismissOnScroll);
    form.ontoggle = event => {
      if (event.newState === 'closed') {
        list.removeEventListener('scroll', dismissOnScroll);
        trigger.popoverTargetElement = null;
        form.remove();
      }
    };
    trigger.after(form);
    trigger.popoverTargetElement = form;
    form.showPopover();
    const box = trigger.getBoundingClientRect();
    const left = Math.min(box.left, innerWidth - form.offsetWidth - 8);
    const above = box.top - form.offsetHeight - 4;
    const top =
      box.bottom + form.offsetHeight + 12 <= innerHeight
        ? box.bottom + 4
        : above >= 8
          ? above
          : innerHeight - form.offsetHeight - 8;
    form.style.left = Math.max(8, left) + 'px';
    form.style.top = Math.max(8, top) + 'px';
    (grid.querySelector('[aria-pressed=true]') || grid.firstChild).focus({ preventScroll: true });
  }
  return trigger;
}

function choices(label, entries, current) {
  const select = el('select');
  select.setAttribute('aria-label', label);
  for (const [value, title] of entries) {
    if (Array.isArray(title)) {
      if (!title.length) continue;
      const group = el('optgroup');
      group.label = value;
      for (const [key, name] of title) group.append(new Option(name, key));
      select.append(group);
    } else {
      select.append(new Option(title, value));
    }
  }
  if (current != null) {
    select.value = current;
    if (select.selectedIndex < 0) select.append(new Option(current, current, true, true));
  }
  return select;
}

export function input(label, value, type = 'text') {
  const control = el('input');
  control.type = type;
  control.setAttribute('aria-label', label);
  control.value = value;
  return control;
}

function labeled(label, control) {
  const wrapper = el('label', 'run-field', label);
  wrapper.append(control);
  return wrapper;
}

function modal(title, fields, apply, reset) {
  const dialog = el('dialog', 'run-dialog');
  dialog.setAttribute('aria-label', title);
  const form = el('form');
  const actions = el('div', 'run-actions');
  const save = el('button', 'run-apply', t('Apply'));
  save.type = 'submit';
  const clear = button(
    t('Reset'),
    () => {
      dialog.close();
      reset();
    },
    null,
    'link',
  );
  actions.append(
    clear,
    el('div', 'spacer'),
    button(t('Cancel'), () => dialog.close(), null, 'run-cancel'),
    save,
  );
  form.append(el('h2', '', title), ...fields, actions);
  dialog.append(form);
  document.body.append(dialog);
  dialog.onclose = () => dialog.remove();
  form.onsubmit = event => {
    event.preventDefault();
    if (apply() !== false) dialog.close();
  };
  dialog.showModal();
}

export function runDetails(run) {
  const dialog = el('dialog', 'run-details');
  dialog.setAttribute('aria-label', t('Details for {0}', run.displayName));
  const heading = el('div', 'heading');
  const dot = el('span', 'dot');
  dot.style.setProperty('--color', run.color);
  heading.append(
    dot,
    el('h2', '', run.displayName),
    el('div', 'spacer'),
    button(t('Close'), () => dialog.close(), 'close'),
  );
  dialog.append(heading);
  function section(title, entries) {
    const fields = el('dl');
    for (const [name, value, code] of entries) {
      if (missing(value)) continue;
      fields.append(el('dt', '', name), el('dd', code ? 'code' : '', value));
    }
    if (fields.childElementCount) dialog.append(el('h3', '', title), fields);
  }
  section(
    t('Run details'),
    Object.entries(metadata)
      .filter(([key]) => key !== 'name')
      .map(([key, label]) => {
        const value = fieldValue(run, key);
        return [t(label), missing(value) ? null : format(value, key), key === 'id'];
      }),
  );
  const environment = {
    runId: 'Run ID',
    command: 'Command',
    commit: 'Git commit',
    os: 'OS',
    python: 'Python',
    gpu: 'GPU',
    gpuCount: 'GPU count',
    cuda: 'CUDA',
  };
  section(
    t('Environment'),
    Object.entries(environment).map(([key, label]) => [
      t(label),
      run.environment?.[key],
      key === 'command' || key === 'commit',
    ]),
  );
  section(
    t('Configuration'),
    Object.entries(run.config || {}).sort(([a], [b]) => collator.compare(a, b)),
  );
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}

export function editRun(run, state, onChange) {
  const name = input(t('Display name'), run.name);
  const color = input(t('Color'), run.color, 'color');
  const group = input(t('Group'), run.group);
  const tags = input(t('Tags'), run.tags.join(', '));
  name.placeholder = run.originalName;
  tags.placeholder = t('Comma-separated tags');
  const pair = el('div', 'run-pair');
  pair.append(labeled(t('Display name'), name), labeled(t('Color'), color));
  const overrides = new Map(Object.entries(state.runOverrides || {}));
  function commit() {
    state.runOverrides = Object.fromEntries(overrides);
    onChange();
  }
  modal(
    t('Edit run'),
    [pair, labeled(t('Group'), group), labeled(t('Tags'), tags)],
    () => {
      const edits = { ...overrides.get(run.id) };
      if (name.value.trim() !== run.name) edits.name = name.value.trim();
      if (color.value !== run.color) edits.color = color.value;
      if (group.value.trim() !== run.group) edits.group = group.value.trim();
      const newTags = [
        ...new Set(
          tags.value
            .split(',')
            .map(t => t.trim())
            .filter(Boolean),
        ),
      ];
      if (newTags.join(', ') !== run.tags.join(', ')) edits.tags = newTags;
      overrides.set(run.id, edits);
      commit();
    },
    () => {
      overrides.delete(run.id);
      commit();
    },
  );
}

export function sortDialog(groups, state, onChange) {
  const options = [['', t('Default order')]];
  if (state.runOrder) options.push(['@manual', t('Manual order')]);
  const field = choices(
    t('Sort by'),
    [...options, ...groups],
    state.runSort || (state.runOrder ? '@manual' : ''),
  );
  const order = choices(
    t('Order'),
    [
      ['asc', t('Ascending')],
      ['desc', t('Descending')],
    ],
    state.runDesc ? 'desc' : 'asc',
  );
  field.onchange = () => {
    order.disabled = !field.value || field.value === '@manual';
  };
  field.onchange();
  function sort(key) {
    if (!key) delete state.runOrder;
    state.runSort = key === '@manual' ? '' : key;
    state.runDesc = !!state.runSort && order.value === 'desc';
    onChange();
  }
  modal(
    t('Sort runs'),
    [labeled(t('Sort by'), field), labeled(t('Order'), order)],
    () => sort(field.value),
    () => sort(''),
  );
}

export function filterDialog(groups, state, onChange) {
  const rules = el('div', 'run-rules');
  function addRule(initial = {}) {
    const row = el('div', 'run-rule');
    const field = choices(t('Field'), groups, initial.field);
    const operator = choices(
      t('Operator'),
      Object.entries(operators).map(([key, label]) => [key, t(label)]),
      initial.op,
    );
    const value = input(t('Value'), initial.term || '');
    value.placeholder = t('Value');
    value.oninput = () => value.setCustomValidity('');
    operator.onchange = () => {
      value.disabled = ['exists', 'missing'].includes(operator.value);
      value.hidden = value.disabled;
      value.setCustomValidity('');
    };
    operator.onchange();
    row.append(
      field,
      operator,
      value,
      button(t('Remove condition'), () => row.remove(), 'close'),
    );
    rules.append(row);
  }
  if (state.runFilters?.length) state.runFilters.forEach(addRule);
  else addRule();
  function commit(conditions) {
    state.runFilters = conditions;
    onChange();
  }
  const add = button(t('+ Add condition'), () => addRule(), null, 'link');
  modal(
    t('Match all conditions'),
    [rules, add],
    () => {
      const next = [];
      for (const row of rules.children) {
        const [field, operator, value] = row.children;
        const term = value.value.trim();
        const op = operator.value;
        if (!term && !value.disabled) continue;
        if (['gt', 'gte', 'lt', 'lte'].includes(op) && !Number.isFinite(+term)) {
          value.setCustomValidity(t('Enter a number.'));
        }
        if (op === 'regex') {
          try {
            matcher(term, true);
          } catch {
            value.setCustomValidity(t('Invalid regular expression.'));
          }
        }
        if (!value.reportValidity()) return false;
        next.push({ field: field.value, op, term });
      }
      commit(next);
    },
    () => commit([]),
  );
}

export function colorDialog(groups, state, onChange) {
  const field = choices(
    t('Color by'),
    [['', t('Auto')], groups[1], [t('Metrics'), groups[2][1]]],
    state.colorBy?.field,
  );
  const stat = choices(
    t('Value'),
    [
      ['latest', t('Latest')],
      ['min', t('Min')],
      ['max', t('Max')],
    ],
    state.colorBy?.stat,
  );
  const statRow = labeled(t('Value'), stat);
  field.onchange = () => {
    statRow.hidden = !field.value.startsWith('metric:');
  };
  field.onchange();
  function commit(rule) {
    state.colorBy = rule;
    onChange();
  }
  modal(
    t('Color by'),
    [labeled(t('Field'), field), statRow],
    () => commit(field.value ? { field: field.value, stat: stat.value } : null),
    () => commit(null),
  );
}
