import { t } from './i18n.js';
import { element } from './ui.js';
import { resetPanelGrid } from './workspace.js';

const minWidth = 278;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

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
  updateCapacity(content);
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
      for (const item of content.querySelectorAll('.metric-card[style]')) item.style.removeProperty('--saved-height');
      apply(view, top);
      save();
    }

    grip.ondblclick = reset;
    grip.onclick = event => { if (event.detail === 0) reset(); };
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

    grip.onpointerdown = start => {
      if (start.button !== 0 || !start.isPrimary) return;
      start.preventDefault();
      grip.setPointerCapture(start.pointerId);
      setDragging(card);
      const initial = card.getBoundingClientRect();
      const height = card.querySelector('.plot').getBoundingClientRect().height;
      const wide = card.classList.contains('wide');
      const { span, gap, capacity } = bounds(content);
      const initialColumns = wide ? 1 : Math.min(view.panelColumns, capacity);
      const hint = element('div', 'size-hint');
      let preview;
      grip.onpointermove = event => {
        const dx = event.clientX - start.clientX, dy = event.clientY - start.clientY;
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
    };
  };
}
