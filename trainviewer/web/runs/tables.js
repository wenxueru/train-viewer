import { t } from '../i18n.js';
import { element, button, promptAction } from '../ui.js';
import { fieldGroups, fieldValue, filterRuns, hiddenRuns, format, matcher, missing } from './model.js';
import { moveBefore } from '../workspace.js';

// Live refresh replaces each table. Keep their scroll positions independent.
const runPositions = new WeakMap();
const comparePositions = new WeakMap();

function restoreScroll(sheet, positions, view) {
  const position = positions.get(view);
  if (position) sheet.scrollTo(...position);
  sheet.onscroll = () => positions.set(view, [sheet.scrollLeft, sheet.scrollTop]);
}

function runDot(run) {
  const dot = element('span', 'dot');
  dot.style.setProperty('--color', run.color);
  return dot;
}

function renderValue(cell, value, field) {
  const text = format(value, field);
  if (field === 'state' && value) {
    const badge = element('span', 'run-state', text);
    badge.dataset.state = value;
    cell.append(badge);
  } else {
    cell.textContent = text;
    if (typeof value === 'number' && field !== 'start') cell.classList.add('numeric');
  }
  if (!missing(value)) cell.title = String(value);
}

// Keep at least one scrolling column visible as the sidebar or viewport changes.
function freezeColumns(sheet, table, count) {
  const header = table.rows[0].cells;
  new ResizeObserver(() => {
    const width = sheet.clientWidth;
    let left = header[0].offsetWidth;
    for (let i = 1; i < count; i++) {
      const size = header[i].offsetWidth;
      const freeze = left + 2 * size <= width;
      const offset = freeze ? left + 'px' : '';
      if (header[i].style.left !== offset) {
        for (const row of table.rows) {
          const cell = row.cells[i];
          cell.classList.toggle('locked', freeze);
          cell.style.left = offset;
        }
      }
      left += size;
    }
  }).observe(sheet);
}

function chooseColumns(groups, columns, save) {
  const panel = element('div', 'column-list');
  const search = element('input', '');
  search.type = 'search';
  search.placeholder = t('Search fields');
  panel.append(search);
  const checked = new Set(columns);
  for (const [name, entries] of groups) {
    if (!entries.length) continue;
    const group = element('div', '');
    group.append(element('strong', '', name));
    for (const [key, title] of entries) {
      const label = element('label', '', title);
      const box = element('input', '');
      box.type = 'checkbox';
      box.checked = checked.has(key);
      box.disabled = key === 'name';
      box.onchange = () => (box.checked ? checked.add(key) : checked.delete(key));
      label.prepend(box);
      group.append(label);
    }
    panel.append(group);
  }
  search.oninput = () => {
    for (const label of panel.querySelectorAll('label')) {
      label.hidden = !label.textContent.toLowerCase().includes(search.value.toLowerCase());
    }
  };
  promptAction(t('Columns'), t('Apply'), panel, () => save([...checked]));
}

export function runTable(container, runs, view, query, change) {
  const groups = fieldGroups(runs);
  const labels = new Map(groups.flatMap(([, fields]) => fields));
  const defaults = [
    'name',
    'state',
    'step',
    'duration',
    ...groups
      .slice(1)
      .flatMap(([, list]) => list.map(([key]) => key))
      .slice(0, 10),
  ];
  const columns = (view.columns || defaults).filter(key => labels.has(key));
  const locked = new Set(['name', ...(view.lockedColumns || [])]);
  columns.sort((a, b) => Number(locked.has(b)) - Number(locked.has(a)));
  function save(order) {
    view.columns = order;
    view.lockedColumns = order.filter(key => key !== 'name' && locked.has(key));
    change('content');
  }

  const items = filterRuns(runs, view).items.filter(
    run =>
      !query ||
      columns.some(key =>
        String(key === 'name' ? run.displayName : (fieldValue(run, key) ?? ''))
          .toLowerCase()
          .includes(query.toLowerCase()),
      ),
  );
  const tools = element('div', 'run-comparison');
  const choose = button('table', t('Columns'));
  choose.className = 'choose-columns';
  choose.append(t('Columns'));
  choose.onclick = () => chooseColumns(groups, columns, save);
  const reset = element('button', 'link', t('Reset columns'));
  reset.onclick = () => {
    delete view.columns;
    delete view.lockedColumns;
    runPositions.delete(view);
    change('content');
  };
  tools.append(
    element('h2', '', t('Runs')),
    element('span', 'count', items.length),
    element('div', 'spacer'),
    reset,
    choose,
  );
  const sheet = element('div', 'sheet run-sheet run-grid');
  const table = element('table', '');
  const head = table.createTHead().insertRow();
  const body = table.createTBody();
  let source;
  for (const [i, key] of columns.entries()) {
    const title = labels.get(key);
    const th = element('th', '');
    const row = element('div', 'heading');
    const sorted = view.runSort === key;
    const label = element('button', 'title', title + (sorted ? (view.runDesc ? ' ↓' : ' ↑') : ''));
    label.title = title;
    th.setAttribute('aria-sort', sorted ? (view.runDesc ? 'descending' : 'ascending') : 'none');
    label.onclick = () => {
      view.runSort = sorted && view.runDesc ? '' : key;
      view.runDesc = sorted && !view.runDesc;
      change();
    };
    row.append(label);
    if (key !== 'name') {
      const pin = button('pin', t(locked.has(key) ? 'Unpin column' : 'Pin column'), () => {
        if (locked.has(key)) locked.delete(key);
        else locked.add(key);
        save(columns);
      });
      pin.setAttribute('aria-pressed', locked.has(key));
      row.append(pin);
      th.draggable = true;
      th.ondragstart = event => {
        source = key;
        th.classList.add('dragging');
        event.dataTransfer.setData('text/plain', key);
      };
      th.ondragend = () => {
        source = null;
        th.classList.remove('dragging');
      };
      th.ondragover = event => {
        if (source) event.preventDefault();
      };
      th.ondrop = event => {
        event.preventDefault();
        if (!source || source === key) return;
        if (locked.has(key)) locked.add(source);
        else locked.delete(source);
        save(moveBefore(columns, source, key, columns.indexOf(source) < i));
      };
    }
    th.append(row);
    head.append(th);
  }
  const hidden = hiddenRuns(runs, view);
  for (const run of items) {
    const row = body.insertRow();
    for (const key of columns) {
      const cell = row.insertCell();
      if (key === 'name') {
        const box = element('input', '');
        box.type = 'checkbox';
        box.checked = !hidden.has(run.id);
        box.setAttribute('aria-label', run.displayName);
        box.onchange = () => {
          if (box.checked) hidden.delete(run.id);
          else hidden.add(run.id);
          delete view.solo;
          view.hidden = [...hidden];
          change();
        };
        cell.append(box, runDot(run), run.displayName);
        cell.title = run.displayName + '\n' + run.id;
      } else {
        renderValue(cell, fieldValue(run, key), key);
      }
    }
  }
  table.style.width = 'calc(var(--first) + var(--column) * ' + (columns.length - 1) + ')';
  sheet.append(table);
  container.append(tools, sheet);
  const pinned = columns.filter(key => locked.has(key)).length;
  if (pinned > 1) freezeColumns(sheet, table, pinned);
  if (!items.length) container.append(element('div', 'empty', t('No matching runs')));
  restoreScroll(sheet, runPositions, view);
}

export function compare(container, runs, state, query, onChange) {
  const toolbar = element('div', 'run-comparison');
  const diff = element('input');
  diff.type = 'checkbox';
  diff.checked = Boolean(state.diffOnly);
  diff.onchange = () => {
    state.diffOnly = diff.checked;
    onChange('content');
  };
  const label = element('label', '', t('Diff only'));
  label.prepend(diff);
  toolbar.append(
    element('h2', '', t('Compare runs')),
    element('span', 'count', runs.length),
    element('div', 'spacer'),
    label,
  );
  container.append(toolbar);
  let matches;
  try {
    matches = matcher(query || '');
  } catch {
    return container.append(element('div', 'empty', t('Invalid regular expression')));
  }
  const sheet = element('div', 'sheet run-sheet');
  const table = element('table');
  const head = table.createTHead().insertRow();
  head.append(element('th', '', t('Field')));
  for (const run of runs) {
    const cell = element('th', 'compare-name', run.name);
    if (run.suffix) cell.append(element('small', '', run.suffix));
    cell.prepend(runDot(run));
    cell.title = run.id;
    head.append(cell);
  }
  for (const [section, fields] of fieldGroups(runs)) {
    const body = element('tbody');
    for (const [field, title] of fields) {
      if (field === 'name') continue;
      const values = runs.map(run => fieldValue(run, field));
      if (values.every(missing)) continue;
      if (state.diffOnly && values.every(value => value === values[0])) continue;
      if (
        query &&
        !matches(title) &&
        !values.some(value => !missing(value) && (matches(value) || matches(format(value, field))))
      )
        continue;
      if (!body.rows.length) {
        const header = element('th', '', section);
        header.colSpan = runs.length + 1;
        body.insertRow().append(header);
      }
      const row = body.insertRow();
      row.append(element('th', '', title));
      for (const value of values) {
        const cell = element('td', '');
        renderValue(cell, value, field);
        row.append(cell);
      }
    }
    if (body.rows.length) table.append(body);
  }
  if (!table.tBodies.length) {
    container.append(
      element('div', 'empty', query ? t('No matching fields') : t('No differences in selected runs')),
    );
    return;
  }
  sheet.append(table);
  container.append(sheet);
  restoreScroll(sheet, comparePositions, state);
}
