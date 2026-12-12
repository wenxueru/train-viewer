import { $ } from './ui.js';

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
    const preferred = value ?? parseInt(getComputedStyle(document.documentElement).getPropertyValue('--side'));
    const width = Math.round(Math.max(min, Math.min(preferred, max)));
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

  grip.onpointerdown = event => {
    if (event.button !== 0 || !event.isPrimary) return;
    event.preventDefault();
    const start = sidebar.offsetWidth;
    const x = event.clientX;
    grip.setPointerCapture(event.pointerId);
    body.classList.add('resizing-side');
    let width = start;
    grip.onpointermove = e => { width = size(start + e.clientX - x); };
    grip.onlostpointercapture = () => {
      grip.onpointermove = null;
      body.classList.remove('resizing-side');
      if (width !== start) save(width);
    };
  };
  grip.ondblclick = () => save(undefined);
  grip.onkeydown = event => {
    const {min, max} = bounds();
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
