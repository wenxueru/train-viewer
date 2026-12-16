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

function panelTarget(source, x, y) {
  const hit = document.elementFromPoint(x, y);
  const section = hit?.closest('[data-panel-section]');
  if (section) {
    if (section.parentElement === source.closest('.metric-branch')) return;
    return { node: section, edge: 'section' };
  }
  let card = hit?.closest('.metric-card');
  if (hit?.matches('.grid')) {
    // Include the gaps between cards and the free space at the end of the last row.
    const gap = parseFloat(getComputedStyle(hit).gap);
    card =
      document.elementFromPoint(x - gap, y)?.closest('.metric-card') ??
      document.elementFromPoint(x, y - gap)?.closest('.metric-card');
    if (card?.parentElement !== hit) {
      const last = hit.lastElementChild;
      if (last?.hasAttribute('data-panel-section')) return { node: last, edge: 'section' };
      if (last && last !== source && y >= last.getBoundingClientRect().top)
        return { node: last, edge: 'right' };
      return;
    }
  }
  if (!card || card === source) return;
  const box = card.getBoundingClientRect();
  const vertical = card.offsetWidth === card.parentElement.clientWidth;
  const position = vertical ? (y - box.top) / box.height : (x - box.left) / box.width;
  // Near the center, move past the target in the direction of travel.
  const after =
    Math.abs(position - 0.5) < 0.1
      ? source.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING
      : position > 0.5;
  const edge = vertical ? (after ? 'bottom' : 'top') : after ? 'right' : 'left';
  return { node: card, edge };
}

export function panelDrag(handle, card, setDragging, drop) {
  onDragStart(handle, start => {
    const scroller = card.closest('main');
    const toolbar = scroller.querySelector('.toolbar');
    const hint = element('div', 'size-hint panel-drag-hint', handle.textContent);
    const events = new AbortController();
    const { signal } = events;
    let x, y, target, frame;

    function schedule() {
      frame ??= requestAnimationFrame(preview);
    }

    function preview() {
      frame = null;
      const top = toolbar.getBoundingClientRect().bottom;
      const bottom = scroller.getBoundingClientRect().bottom;
      const speed = Math.min(0, y - top - 40) + Math.max(0, y - bottom + 40);
      if (speed) scroller.scrollTop += clamp(speed / 3, -20, 20);

      const next = panelTarget(card, x, y);
      hint.style.left = Math.min(x + 12, innerWidth - hint.offsetWidth - 8) + 'px';
      hint.style.top = Math.max(6, y - 36) + 'px';
      if (target?.node === next?.node && target?.edge === next?.edge) return;
      if (target) delete target.node.dataset.insert;
      target = next;
      if (target) target.node.dataset.insert = target.edge;
    }

    function move(event) {
      if (event.pointerId !== start.pointerId) return;
      x = event.clientX;
      y = event.clientY;
      if (!hint.isConnected) {
        if (Math.hypot(x - start.clientX, y - start.clientY) < 5) return;
        document.body.append(hint);
        card.classList.add('moving');
        // Both wheel and edge scrolling can move a new card under a stationary pointer.
        scroller.addEventListener('scroll', schedule, { signal });
      }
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
      const end =
        event.type === 'pointerup' && hint.isConnected && panelTarget(card, event.clientX, event.clientY);
      hint.remove();
      card.classList.remove('moving');
      if (target) delete target.node.dataset.insert;
      setDragging(null);
      if (end) drop(end.node, end.edge);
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
