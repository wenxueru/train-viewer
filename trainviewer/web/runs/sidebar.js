import { element as el, choiceMenu } from '../ui.js';
import { t } from '../i18n.js';
import {
  groupName,
  groupStyles,
  fieldGroups,
  filterRuns,
  format,
  hiddenRuns,
  metadata,
  missing,
  operators,
  reorderRuns,
} from './model.js';
import {
  icon,
  button,
  styleButton,
  input,
  runDetails,
  editRun,
  sortDialog,
  filterDialog,
  colorDialog,
} from './controls.js';

// Live refresh can replace the sidebar during the double-click interval.
const pendingClicks = new WeakMap();

export function sidebar(container, runs, state, onChange, highlight) {
  const active = document.activeElement;
  const selection =
    active === container.querySelector('#findRun') ? [active.selectionStart, active.selectionEnd] : null;
  const scroll = container.querySelector('#runs')?.scrollTop ?? 0;
  const heading = el('div', 'heading');
  const count = el('button', 'count');
  count.id = 'runCount';
  const countHint = el('span', 'count-hint');
  countHint.setAttribute('aria-hidden', 'true');
  heading.append(el('h2', '', t('Runs')), count, countHint);
  const search = el('label', 'search');
  const query = input(t('Filter runs'), state.runQuery || '', 'search');
  query.id = 'findRun';
  query.placeholder = t('Search runs');
  query.title = t('Search by name, path, source, group, tag or /regex/');
  search.append(icon('search'), query);

  const groups = fieldGroups(runs);
  function setGrouping(key) {
    state.groupBy = key;
    state.foldedRunGroups = [];
  }
  function openGrouping() {
    const fields = groups[0][1].filter(([key]) =>
      ['name', 'group', 'tags', 'state', 'format', 'host'].includes(key),
    );
    const options = [['', t('No grouping')], ['all', t('All runs')], ...fields];
    choiceMenu(
      group,
      [[t('Group by'), options], groups[1]],
      state.groupBy,
      key => {
        if (key !== state.groupBy) {
          setGrouping(key);
          onChange();
        }
        container.querySelector('#groupRuns').focus({ preventScroll: true });
      },
      { alignTo: toolbar, search: groups[1][1].length > 8 && t('Search fields') },
    );
  }
  const sort = button(t('Sort runs'), () => sortDialog(groups, state, onChange), 'sort');
  const filter = button(t('Filter conditions'), () => filterDialog(groups, state, onChange), 'filter');
  const toolbar = el('div', 'run-tools');
  const group = button(t('Group runs by field'), openGrouping, 'group');
  group.id = 'groupRuns';
  group.setAttribute('aria-haspopup', 'menu');
  group.setAttribute('aria-expanded', 'false');
  group.classList.toggle('active', !!state.groupBy);
  group.append(t('Group'));
  filter.append(t('Filter'));
  sort.append(t('Sort'));
  const palette = button(t('Color by'), () => colorDialog(groups, state, onChange), 'palette');
  palette.classList.toggle('active', !!state.colorBy);
  toolbar.append(filter, group, sort, palette);

  const activeRules = el('div', 'run-applied');
  function chip(label, remove) {
    const clear = button(
      t('Remove {0}', label),
      () => {
        remove();
        onChange();
      },
      null,
      'run-chip',
    );
    clear.replaceChildren(el('span', '', label), icon('close'));
    activeRules.append(clear);
  }
  const fieldTitle = field =>
    metadata[field]
      ? t(metadata[field])
      : field.replace(/^metric:/, t('Latest') + ' · ').replace(/^config:/, t('Config') + ' · ');
  if (state.solo) {
    const run = runs.find(run => run.id === state.solo);
    chip(t('Solo · {0}', run?.displayName || state.solo), () => {
      delete state.solo;
    });
  }
  if (state.groupBy) {
    const label = state.groupBy === 'all' ? t('All runs') : fieldTitle(state.groupBy);
    chip(t('By {0}', label), () => setGrouping(''));
  }
  if (state.colorBy) {
    const { field, stat } = state.colorBy;
    const key = field.startsWith('metric:')
      ? t({ latest: 'Latest', min: 'Min', max: 'Max' }[stat]) + ' · ' + field.slice(7)
      : fieldTitle(field);
    chip(t('Color by {0}', key), () => {
      delete state.colorBy;
    });
    activeRules.lastChild.classList.add('color-rule');
  }
  if (state.runSort) {
    chip((state.runDesc ? '↓ ' : '↑ ') + fieldTitle(state.runSort), () => {
      state.runSort = '';
    });
  }
  state.runFilters?.forEach(({ field, op, term }, index) => {
    const suffix = ['exists', 'missing'].includes(op) ? '' : ' ' + term;
    chip(fieldTitle(field) + ' ' + t(operators[op]) + suffix, () => state.runFilters.splice(index, 1));
  });

  const list = el('div');
  list.id = 'runs';
  let previousHint = container.querySelector('.run-hint:not([hidden])')?.dataset.runId;
  const hint = el('div', 'run-hint');
  hint.hidden = true;
  container.replaceChildren(heading, search, toolbar, activeRules, list, hint);
  const hidden = hiddenRuns(runs, state);
  const folded = new Set(state.foldedRunGroups);
  const styles = groupStyles(runs, state.groupBy, state.groupColors, state.groupLines);
  const pending = pendingClicks.get(state) ?? { ids: new Set() };
  function applySelection(items = [], checked) {
    // Bulk changes leave the saved selection outside the group or filter intact.
    const target = items.length && state.solo ? new Set(state.hidden) : hidden;
    clearTimeout(pending.timer);
    pendingClicks.delete(state);
    for (const id of pending.ids) {
      if (hidden.has(id)) target.delete(id);
      else target.add(id);
    }
    pending.ids.clear();
    for (const r of items) {
      if (checked) target.delete(r.id);
      else target.add(r.id);
    }
    delete state.solo;
    state.hidden = [...target];
  }
  function toggle(items, checked) {
    applySelection(items, checked);
    onChange();
  }
  pending.commit = toggle;
  let drag;
  function finishDrag() {
    if (!drag) return;
    drag = null;
    list.classList.remove('dragging');
    list.querySelector('.moving')?.classList.remove('moving');
    list.querySelector('[data-drop]')?.removeAttribute('data-drop');
    if (pending.ids.size) pending.timer = setTimeout(() => pending.commit(), 0);
  }
  function bindRunOrder(row, label, id, ids) {
    ids.push(id);
    label.dataset.runId = id;
    label.draggable = true;
    label.setAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown');
    label.ondragstart = event => {
      clearTimeout(pending.timer);
      drag = { id, ids };
      hint.hidden = true;
      highlight(null);
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-trainviewer-run', id);
      list.classList.add('dragging');
      row.classList.add('moving');
    };
    label.ondragend = finishDrag;
    row.ondragover = event => {
      if (drag?.ids !== ids || drag.id === id) return;
      event.preventDefault();
      const rect = row.getBoundingClientRect();
      row.dataset.drop = event.clientY < rect.top + rect.height / 2 ? 'before' : 'after';
    };
    row.ondragleave = event => {
      if (!row.contains(event.relatedTarget)) delete row.dataset.drop;
    };
    row.ondrop = event => {
      if (drag?.ids !== ids || drag.id === id) return;
      event.preventDefault();
      const changed = reorderRuns(runs, state, ids, drag.id, id, row.dataset.drop === 'after');
      finishDrag();
      if (changed) onChange();
    };
    label.onkeydown = event => {
      if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const down = event.key === 'ArrowDown';
      const target = ids[ids.indexOf(id) + (down ? 1 : -1)];
      if (target == null) return;
      reorderRuns(runs, state, ids, id, target, down);
      onChange();
      document.activeElement.scrollIntoView({ block: 'nearest' });
    };
  }
  function runRow(run, nested, ids) {
    const row = el('div', nested ? 'run-item nested' : 'run-item');
    const dot = styleButton(run.displayName, run, false, (field, value) => {
      const edits = { ...state.runOverrides?.[run.id] };
      if (value) edits[field] = value;
      else delete edits[field];
      state.runOverrides = { ...state.runOverrides, [run.id]: edits };
      if (!Object.keys(edits).length) delete state.runOverrides[run.id];
      onChange();
    });
    const label = el('button', 'run');
    bindRunOrder(row, label, run.id, ids);
    label.setAttribute('aria-pressed', !hidden.has(run.id));
    function solo() {
      pendingClicks.delete(state);
      pending.ids.delete(run.id);
      if (pending.ids.size) applySelection();
      if (state.solo === run.id) delete state.solo;
      else state.solo = run.id;
      onChange();
    }
    // Batch rapid clicks on different rows without hiding the target of a double-click.
    label.onclick = event => {
      clearTimeout(pending.timer);
      if (event.detail === 2 || event.altKey) return solo();
      if (pending.ids.has(run.id)) pending.ids.delete(run.id);
      else pending.ids.add(run.id);
      if (!event.detail) return pending.commit();
      pendingClicks.set(state, pending);
      pending.timer = setTimeout(() => pending.commit(), 280);
    };
    const useSuffix = nested && state.groupBy === 'name' && run.suffix;
    label.setAttribute('aria-label', run.displayName);
    const title = el('span', 'run-title');
    title.append(el('span', 'name', useSuffix || run.name));
    if (!useSuffix && run.suffix) title.append(el('small', '', run.suffix));
    const step = run.lastStep == null ? '' : t('Step {0}', format(run.lastStep, 'step'));
    label.append(title, el('span', 'run-meta', [run.format, step].filter(Boolean).join(' · ')));
    function showDetails() {
      if (drag) return;
      highlight([run.id]);
      const box = row.getBoundingClientRect();
      const details = [run.format, t(run.state), run.group, ...run.tags].filter(Boolean);
      if (!missing(run.colorValue))
        details.push(state.colorBy.field.replace(/^(metric|config):/, '') + ' = ' + run.colorValue);
      hint.replaceChildren(
        el('strong', '', run.displayName),
        el('div', '', details.join(' · ')),
        el('div', 'path', run.id),
      );
      hint.append(el('div', 'gesture', t('Drag to reorder · Double-click to solo or restore')));
      // A live sidebar update can re-enter the same row under a stationary pointer.
      hint.style.animation = previousHint === run.id ? 'none' : '';
      hint.dataset.runId = run.id;
      previousHint = undefined;
      hint.hidden = false;
      const left = box.right + 14;
      const beside = left + hint.offsetWidth < innerWidth;
      hint.style.left = (beside ? left : 8) + 'px';
      const top = beside ? box.top : box.bottom + 6;
      hint.style.top =
        Math.max(6, top + hint.offsetHeight > innerHeight - 8 ? box.top - hint.offsetHeight - 6 : top) + 'px';
    }
    label.onpointerenter = showDetails;
    label.onfocus = () => {
      if (label.matches(':focus-visible')) showDetails();
    };
    label.onpointerleave = label.onblur = () => {
      hint.hidden = true;
      highlight(null);
    };
    const pin = button(
      t(run.pinned ? 'Unpin {0}' : 'Pin {0}', run.displayName),
      () => {
        const pins = new Set(state.pinned);
        if (run.pinned) pins.delete(run.id);
        else pins.add(run.id);
        state.pinned = [...pins];
        if (!run.pinned) list.scrollTop = 0;
        onChange();
      },
      'pin',
    );
    pin.setAttribute('aria-pressed', run.pinned);
    const info = button(t('Details for {0}', run.displayName), () => runDetails(run), 'info');
    row.append(
      dot,
      label,
      pin,
      info,
      button(t('Edit {0}', run.displayName), () => editRun(run, state, onChange), 'edit'),
    );
    return row;
  }
  function groupRow(name, members) {
    const row = el('div', 'run-group');
    const check = el('input');
    check.type = 'checkbox';
    const title = groupName(members[0], state.groupBy, true);
    check.setAttribute('aria-label', t('Select group {0}', title));
    check.checked = members.every(r => !hidden.has(r.id));
    check.indeterminate = !check.checked && members.some(r => !hidden.has(r.id));
    check.onchange = () => toggle(members, check.checked);
    const label = button(
      title,
      () => {
        if (folded.has(name)) folded.delete(name);
        else folded.add(name);
        state.foldedRunGroups = [...folded];
        renderRows();
        onChange('save');
      },
      'down',
      'run-group-name',
    );
    label.onpointerenter = () => highlight(members.map(run => run.id));
    label.onpointerleave = () => highlight(null);
    label.setAttribute('aria-expanded', !folded.has(name));
    label.prepend(el('span', 'name', title), el('span', 'count', members.length));
    const dot = styleButton(title, styles.get(name), true, (property, value) => {
      const key = property === 'color' ? 'groupColors' : 'groupLines';
      const field = state.groupBy;
      const overrides = { ...state[key]?.[field], [name]: value };
      if (!value) delete overrides[name];
      state[key] = { ...state[key], [field]: overrides };
      if (!Object.keys(overrides).length) delete state[key][field];
      onChange();
    });
    row.append(check, dot, label);
    return row;
  }
  function renderRows() {
    const { items, error } = filterRuns(runs, state);
    const selected = items.filter(run => !hidden.has(run.id)).length;
    count.textContent = selected + '/' + runs.length;
    const allSelected = selected === items.length;
    const filtered = items.length !== runs.length;
    countHint.textContent = filtered
      ? t(allSelected ? 'Clear matches' : 'Select matches')
      : t(allSelected ? 'Deselect all' : 'Select all');
    count.disabled = !items.length;
    count.setAttribute('aria-label', items.length ? countHint.textContent : t('Runs'));
    count.title = t('{0} selected · {1} matching · {2} total', selected, items.length, runs.length);
    count.onclick = () => toggle(items, !allSelected);
    const grouped = new Map();
    const pinned = items.filter(run => run.pinned);
    for (const run of items) {
      const name = state.groupBy ? groupName(run, state.groupBy) : '';
      if (!grouped.has(name)) grouped.set(name, []);
      grouped.get(name).push(run);
    }
    const fragment = document.createDocumentFragment();
    if (pinned.length) {
      fragment.append(el('div', 'pin-label', t('Pinned')));
      const ids = [];
      for (const run of pinned) fragment.append(runRow(run, false, ids));
      fragment.append(el('div', 'pin-divider'));
    }
    const ungrouped = [];
    for (const [name, members] of grouped) {
      const style = styles.get(name);
      const nested = style && (state.groupBy !== 'name' || style.count > 1 || style.custom);
      if (nested) {
        fragment.append(groupRow(name, members));
        if (folded.has(name)) continue;
      }
      const ids = nested ? [] : ungrouped;
      for (const run of members) if (!run.pinned) fragment.append(runRow(run, nested, ids));
    }
    if (error || (!items.length && runs.length)) {
      fragment.append(el('p', 'run-notice', error || t('No matching runs')));
    }
    hint.hidden = true;
    list.replaceChildren(fragment);
  }
  query.oninput = () => {
    state.runQuery = query.value;
    renderRows();
    onChange('content');
  };
  renderRows();
  list.scrollTop = scroll;
  // Restoring the saved position also queues a scroll event.
  let position = list.scrollTop;
  list.onscroll = () => {
    if (list.scrollTop !== position) hint.hidden = true;
    position = list.scrollTop;
  };
  if (selection) {
    query.focus({ preventScroll: true });
    query.setSelectionRange(...selection);
  } else if (active?.id === count.id) {
    count.focus({ preventScroll: true });
  } else if (active?.dataset.runId) {
    list
      .querySelector(`.run[data-run-id="${CSS.escape(active.dataset.runId)}"]`)
      ?.focus({ preventScroll: true });
  }
}
