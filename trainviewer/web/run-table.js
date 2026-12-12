import { t } from './i18n.js';
import { element, button, promptAction } from './ui.js';
import { fieldGroups, fieldValue, filterRuns, hiddenRuns, renderValue } from './runs.js';
import { moveBefore } from './workspace.js';

const positions = new WeakMap();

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
      box.onchange = () => box.checked ? checked.add(key) : checked.delete(key);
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
  const defaults = ['name','state','step','duration',...groups.slice(1).flatMap(([, list]) => list.map(([key]) => key)).slice(0, 10)];
  const columns = (view.columns || defaults).filter(key => labels.has(key));
  const locked = new Set(['name', ...(view.lockedColumns || [])]);
  columns.sort((a, b) => Number(locked.has(b)) - Number(locked.has(a)));
  function save(order) {
    view.columns = order;
    view.lockedColumns = order.filter(key => key !== 'name' && locked.has(key));
    change('content');
  }

  const items = filterRuns(runs, view).items.filter(run => !query ||
    columns.some(key => String(key === 'name' ? run.displayName : fieldValue(run, key) ?? '').toLowerCase().includes(query.toLowerCase())));
  const tools = element('div', 'run-comparison');
  const choose = button('table', t('Columns'));
  choose.className = 'choose-columns';
  choose.append(t('Columns'));
  choose.onclick = () => chooseColumns(groups, columns, save);
  const reset = element('button', 'link', t('Reset columns'));
  reset.onclick = () => {
    delete view.columns;
    delete view.lockedColumns;
    positions.delete(view);
    change('content');
  };
  tools.append(element('h2', '', t('Runs')), element('span', 'count', items.length), element('div','spacer'), reset, choose);
  const sheet = element('div','sheet run-sheet run-grid');
  const table = element('table', '');
  const head = table.createTHead().insertRow();
  const body = table.createTBody();
  let source;
  for (const [i, key] of columns.entries()) {
    const title = labels.get(key);
    const th = element('th', '');
    const row = element('div','heading');
    const sorted = view.runSort === key;
    const label = element('button','title', title + (sorted ? view.runDesc ? ' ↓' : ' ↑' : ''));
    label.title = title;
    th.setAttribute('aria-sort', sorted ? view.runDesc ? 'descending' : 'ascending' : 'none');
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
      th.ondragover = event => { if (source) event.preventDefault(); };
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
        const dot = element('span', 'dot');
        dot.style.setProperty('--color', run.color);
        cell.append(box, dot, run.displayName);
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
  const position = positions.get(view);
  if (position) sheet.scrollTo(...position);
  sheet.onscroll = () => positions.set(view, [sheet.scrollLeft, sheet.scrollTop]);
}
