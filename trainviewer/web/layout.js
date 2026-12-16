import { t } from './i18n.js';
import { $, element } from './ui.js';
import { resetPanelGrid } from './workspace.js';

const minWidth = 278;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

function onDragStart(grip, start) {
  grip.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    grip.setPointerCapture(event.pointerId);
    start(event);
  };
}

// Only uniform grids can make room without shifting the rows under the pointer.
function gridCells(grid) {
  const regular = grid.querySelector('.metric-card:not(.wide)');
  if (regular && regular.offsetWidth !== grid.clientWidth && grid.querySelector('.wide')) return;
  // Older workspaces can store a different height per panel.
  if (
    !getComputedStyle(grid).getPropertyValue('--panel-height') &&
    grid.querySelector('[style*="--saved-height"]')
  )
    return;
  return grid.querySelectorAll('.metric-card');
}

function insertion(source, node, vertical, position) {
  if (node === source) return;
  // Near the center, move past the target in the direction of travel.
  const after =
    Math.abs(position - 0.5) < 0.1
      ? source.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING
      : position > 0.5;
  const edge = vertical ? (after ? 'bottom' : 'top') : after ? 'right' : 'left';
  return { node, edge, after };
}

function panelTarget(source, slot, cells, x, y) {
  const hit = document.elementFromPoint(x, y);
  const section = hit?.closest('[data-panel-section]');
  if (section) {
    if (section.parentElement === source.closest('.metric-branch')) return;
    return { node: section, edge: 'section' };
  }
  const grid = hit?.closest('.grid');
  if (!grid) return;
  const gap = parseFloat(getComputedStyle(grid).gap);
  if (cells && grid === source.parentElement) {
    // Hit-test the original cells, independently of any charts sliding across them.
    const box = grid.getBoundingClientRect();
    const columns = Math.round((box.width + gap) / (slot.getBoundingClientRect().width + gap));
    const rows = Math.ceil(cells.length / columns);
    const col = ((x - box.left + gap / 2) * columns) / (box.width + gap);
    const row = ((y - box.top + gap / 2) * rows) / (box.height + gap);
    const index = Math.floor(row) * columns + Math.floor(col);
    if (index >= cells.length) return insertion(source, cells[cells.length - 1], false, 1);
    return insertion(source, cells[index], columns === 1, (columns === 1 ? row : col) % 1);
  }

  // In stationary grids, include the gaps and unused space on the last row.
  const item = '.metric-card, .panel-slot';
  let card =
    hit.closest(item) ??
    document.elementFromPoint(x - gap, y)?.closest(item) ??
    document.elementFromPoint(x, y - gap)?.closest(item) ??
    document.elementFromPoint(x - gap, y - gap)?.closest(item);
  if (card?.parentElement !== grid) {
    card = grid.lastElementChild;
    if (card === source || y < card.getBoundingClientRect().top) return;
    if (card.hasAttribute('data-panel-section')) return { node: card, edge: 'section' };
  }
  if (card === slot) return;
  const box = card.getBoundingClientRect();
  const vertical = card.offsetWidth === grid.clientWidth;
  return insertion(
    source,
    card,
    vertical,
    vertical ? (y - box.top) / box.height : (x - box.left) / box.width,
  );
}

function slide(node, from, to) {
  const dx = from.left - to.left;
  const dy = from.top - to.top;
  if (!dx && !dy && from.width === to.width && from.height === to.height) return;
  const transform = `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})`;
  node.animate(
    [
      { transform, transformOrigin: 'top left', zIndex: 1 },
      { transform: 'none', transformOrigin: 'top left', zIndex: 1 },
    ],
    { duration: 170, easing: 'ease-out' },
  );
}

function placeSlot(slot, before, animate) {
  const grid = slot.parentElement;
  if (before === slot || slot.nextElementSibling === before) return;
  // Start interrupted slides at their current visual position, including on Escape.
  const cards = animate ? Array.from(grid.querySelectorAll('.metric-card:not(:empty, :popover-open)')) : [];
  const from = cards.map(node => node.getBoundingClientRect());
  for (const animation of cards.flatMap(node => node.getAnimations())) animation.cancel();
  grid.insertBefore(slot, before);
  const to = cards.map(node => node.getBoundingClientRect());
  cards.forEach((node, i) => slide(node, from[i], to[i]));
}

export function panelDrag(handle, card, setDragging, drop) {
  onDragStart(handle, start => {
    const scroller = card.closest('main');
    const toolbar = scroller.querySelector('.toolbar');
    const slot = element('div', 'panel-slot');
    const grid = card.parentElement;
    for (const animation of card.getAnimations()) animation.cancel();
    const box = card.getBoundingClientRect();
    const offsetX = start.clientX - box.left;
    const offsetY = start.clientY - box.top;
    const scale = Math.min(0.86, 410 / box.width, 270 / box.height);
    const animate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    const events = new AbortController();
    const { signal } = events;
    let x, y, cells, target, frame;

    function schedule() {
      frame ??= requestAnimationFrame(preview);
    }

    function preview() {
      frame = null;
      const top = toolbar.getBoundingClientRect().bottom;
      const bottom = scroller.getBoundingClientRect().bottom;
      const speed = Math.min(0, y - top - 40) + Math.max(0, y - bottom + 40);
      if (speed) scroller.scrollTop += clamp(speed / 3, -20, 20);

      const next = panelTarget(card, slot, cells, x, y);
      if (target?.node === next?.node && target?.edge === next?.edge) return;
      if (target) delete target.node.dataset.insert;
      target = next;
      if (cells && target?.node.parentElement === grid) {
        placeSlot(slot, target.after ? target.node.nextElementSibling : target.node, animate);
      } else {
        placeSlot(slot, card, animate);
        if (target) target.node.dataset.insert = target.edge;
      }
    }

    function move(event) {
      if (event.pointerId !== start.pointerId) return;
      x = event.clientX;
      y = event.clientY;
      if (!slot.isConnected) {
        if (Math.hypot(x - start.clientX, y - start.clientY) < 5) return;
        // Keep the live canvas and pointer capture on the original card.
        cells = gridCells(grid);
        slot.classList.toggle('wide', card.classList.contains('wide'));
        slot.style.height = box.height + 'px';
        card.before(slot);
        card.style.width = box.width + 'px';
        card.style.height = box.height + 'px';
        card.style.transformOrigin = `${offsetX}px ${offsetY}px`;
        card.style.scale = scale;
        // The top layer keeps viewport coordinates even inside a scrollable CSS container.
        card.popover = 'manual';
        card.showPopover();
        // Both wheel and edge scrolling can move a new card under a stationary pointer.
        scroller.addEventListener('scroll', schedule, { signal });
      }
      card.style.translate = `${x - offsetX}px ${y - offsetY}px`;
      schedule();
    }

    function finish(event) {
      if ('pointerId' in event && event.pointerId !== start.pointerId) return;
      if (event.type === 'keydown') {
        if (event.key !== 'Escape') return;
        event.preventDefault();
      }
      events.abort();
      cancelAnimationFrame(frame);
      if (handle.hasPointerCapture(start.pointerId)) handle.releasePointerCapture(start.pointerId);
      if (!slot.isConnected) return setDragging(null);
      const end = event.type === 'pointerup' && panelTarget(card, slot, cells, event.clientX, event.clientY);
      const from = card.getBoundingClientRect();
      if (!end) placeSlot(slot, card, animate);
      slot.remove();
      card.hidePopover();
      card.removeAttribute('popover');
      Object.assign(card.style, { width: '', height: '', translate: '', scale: '', transformOrigin: '' });
      if (target) delete target.node.dataset.insert;
      setDragging(null);
      // Returning to the same visible position must not reorder hidden panels.
      if (end && end.node !== (end.after ? card.previousElementSibling : card.nextElementSibling))
        drop(end.node, end.edge);

      // A committed move rebuilds the dashboard, so the landing card can be a new element.
      const landed = document.getElementById(card.id);
      if (!animate || !landed || end?.edge === 'section') return;
      const to = landed.getBoundingClientRect();
      if (to.bottom < 0 || to.top > innerHeight) return;
      slide(landed, from, to);
    }

    setDragging(card);
    handle.addEventListener('pointermove', move, { signal });
    handle.addEventListener('pointerup', finish, { signal });
    document.addEventListener('lostpointercapture', finish, { signal });
    document.addEventListener('keydown', finish, { capture: true, signal });
    window.addEventListener('blur', finish, { signal });
  });
}

function bounds(content) {
  const gap = parseFloat(getComputedStyle(content).getPropertyValue('--gap'));
  const span = content.getBoundingClientRect().width + gap;
  return { gap, span, capacity: Math.max(1, Math.floor(span / (minWidth + gap))) };
}

// Keep the available space independent of the preferred column count and drag preview.
export function updateCapacity(content) {
  content.style.setProperty('--capacity', bounds(content).capacity);
}

export function panelGrid(content, view, save, setDragging) {
  function show({ panelColumns, panelHeight }) {
    content.style.setProperty('--columns', panelColumns);
    content.style.setProperty('--panel-height', panelHeight ? panelHeight + 'px' : '');
  }
  show(view);

  return function attachGrip(card, id) {
    const grip = element('button', 'size-grip');
    grip.title = t('Drag or use arrow keys to resize all panels · Double-click to reset');
    grip.setAttribute('aria-label', grip.title);
    card.append(grip);

    // Reflow also moves rows above the current card. Keep its top in place.
    function apply(size, top) {
      show(size);
      const box = card.getBoundingClientRect();
      content.parentElement.scrollTop += box.top - top;
      return box;
    }

    function reset() {
      const top = card.getBoundingClientRect().top;
      resetPanelGrid(view);
      for (const item of content.querySelectorAll('.metric-card[style]'))
        item.style.removeProperty('--saved-height');
      apply(view, top);
      save();
    }

    grip.ondblclick = reset;
    grip.onclick = event => {
      if (event.detail === 0) reset();
    };
    grip.onkeydown = event => {
      const { key } = event;
      if (!key.startsWith('Arrow') && key !== 'Home') return;
      event.preventDefault();
      if (key === 'Home') return reset();
      const top = card.getBoundingClientRect().top;
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        const height = card.querySelector('.plot').clientHeight;
        view.panelHeight = clamp(height + (key === 'ArrowUp' ? -20 : 20), 140, 900);
      } else {
        const { capacity } = bounds(content);
        const columns = Math.min(view.panelColumns, capacity);
        const target = clamp(columns + (key === 'ArrowLeft' ? 1 : -1), 1, capacity);
        if (target === columns) return;
        view.panelColumns = target;
      }
      apply(view, top);
      save();
    };

    onDragStart(grip, start => {
      setDragging(card);
      const initial = card.getBoundingClientRect();
      const height = card.querySelector('.plot').getBoundingClientRect().height;
      const wide = card.classList.contains('wide');
      const { span, gap, capacity } = bounds(content);
      const initialColumns = wide ? 1 : Math.min(view.panelColumns, capacity);
      const hint = element('div', 'size-hint');
      let preview;
      grip.onpointermove = event => {
        const dx = event.clientX - start.clientX,
          dy = event.clientY - start.clientY;
        if (!preview && Math.max(Math.abs(dx), Math.abs(dy)) < 5) return;
        const width = Math.max(minWidth, initial.width + dx);
        const target = clamp(Math.round(span / (width + gap)), 1, capacity);
        preview = {
          panelColumns: target === initialColumns ? view.panelColumns : target,
          panelHeight: Math.abs(dy) < 5 ? view.panelHeight : clamp(Math.round(height + dy), 140, 900),
        };
        if (wide) card.classList.toggle('wide', target === 1);
        const box = apply(preview, initial.top);
        if (!hint.isConnected) content.append(hint);
        const label = target === 1 ? t('1 column') : t('{0} columns', target);
        hint.textContent = label + ' · ' + Math.round(box.width) + ' × ' + Math.round(box.height);
        hint.style.left = clamp(event.clientX + 12, 8, innerWidth - 168) + 'px';
        hint.style.top = Math.max(8, event.clientY - 42) + 'px';
      };
      grip.onpointerup = () => {
        if (!preview) return;
        Object.assign(view, preview);
        if (wide && !card.classList.contains('wide')) delete view.sizes[id].wide;
        preview = null;
        save();
      };
      grip.onlostpointercapture = () => {
        hint.remove();
        setDragging(null);
        grip.onpointermove = grip.onpointerup = grip.onlostpointercapture = null;
        if (preview) {
          card.classList.toggle('wide', wide);
          apply(view, initial.top);
        }
      };
    });
  };
}

export function initSidebar(workspace) {
  const body = document.body;
  const sidebar = $('aside');
  const grip = $('#sidebarResize');
  const compact = matchMedia('(max-width:820px)');

  function bounds() {
    const max = Math.max(0, Math.min(600, innerWidth - (compact.matches ? 32 : 440)));
    return { min: Math.min(236, max), max };
  }

  function size(value) {
    const { min, max } = bounds();
    const preferred =
      value ?? parseInt(getComputedStyle(document.documentElement).getPropertyValue('--side'));
    const width = Math.round(clamp(preferred, min, max));
    body.style.setProperty('--side', width + 'px');
    grip.setAttribute('aria-valuemin', min);
    grip.setAttribute('aria-valuemax', max);
    grip.setAttribute('aria-valuenow', width);
    return width;
  }

  function save(value) {
    const width = size(value);
    workspace.data.sidebarWidth = value == null ? undefined : width;
    workspace.changed();
  }

  function collapse(hidden) {
    body.classList.toggle('hide-side', hidden);
    $('#toggle').setAttribute('aria-expanded', !hidden);
  }

  collapse(compact.matches);
  compact.onchange = () => collapse(compact.matches);
  $('#toggle').onclick = () => collapse(!body.classList.contains('hide-side'));
  $('main').addEventListener('click', () => {
    if (compact.matches) collapse(true);
  });

  onDragStart(grip, event => {
    const start = sidebar.offsetWidth;
    const x = event.clientX;
    body.classList.add('resizing-side');
    let width = start;
    grip.onpointermove = e => {
      width = size(start + e.clientX - x);
    };
    grip.onlostpointercapture = () => {
      grip.onpointermove = grip.onlostpointercapture = null;
      body.classList.remove('resizing-side');
      if (width !== start) save(width);
    };
  });
  grip.ondblclick = () => save(undefined);
  grip.onkeydown = event => {
    const { min, max } = bounds();
    const step = event.shiftKey ? 40 : 10;
    const current = sidebar.offsetWidth;
    const next = { ArrowLeft: current - step, ArrowRight: current + step, Home: min, End: max };
    if (!Object.hasOwn(next, event.key)) return;
    event.preventDefault();
    save(next[event.key]);
  };
  const restore = () => size(workspace.data.sidebarWidth);
  window.addEventListener('resize', restore);
  restore();
  return restore;
}
