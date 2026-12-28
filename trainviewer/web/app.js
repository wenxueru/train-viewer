import { initSidebar } from './layout.js';
import { bindLabels, locale, setLanguage, t } from './i18n.js';
import { $, element, icon, initUI, popup, dismissMenu, askName, promptAction } from './ui.js';
import { controls } from './panels/controls.js';
import {
  Workspace,
  newView,
  namesOf,
  autoPanels,
  buildPanels,
  sectionTree,
  expandSection,
  addSection,
  metricLevels,
  setMetricDepth,
} from './workspace.js';
import {
  dashboard,
  chartsBusy,
  highlightRuns,
  resetZoom,
  settings,
  unlockCursor,
} from './panels/dashboard.js';
import { prepareRuns, visibleRuns } from './runs/model.js';
import { sidebar } from './runs/sidebar.js';
import { runTable, compare } from './runs/tables.js';
import { logs } from './views/logs.js';
import { renderMedia } from './views/media.js';
import { defaultStyle } from './charts/line-style.js';

initUI();
const translatePage = bindLabels(document.body);
const languageButton = $('#language');
const params = new URLSearchParams(location.search);
const preferredLanguage = params.get('lang') || navigator.language;
function applyLanguage() {
  setLanguage(workspace.data.language || preferredLanguage);
  document.documentElement.lang = locale;
  translatePage();
  languageButton.textContent = locale === 'en' ? '中文' : 'EN';
  languageButton.title = locale === 'en' ? '切换到中文' : 'Switch to English';
  languageButton.setAttribute('aria-label', languageButton.title);
  updateLive();
}
languageButton.onclick = () => {
  workspace.data.language = locale === 'en' ? 'zh-CN' : 'en';
  applyLanguage();
  change();
};

const content = $('#content');
const search = $('#findMetric');
// Searching opens matching branches without changing the saved folds.
const searchFolds = { collapsed: [] };
const folds = () => (search.value.trim() ? searchFolds : workspace.view);
const workspace = new Workspace(notice);
const runSlots = new Map();
let runs = [],
  automatic = [],
  etag,
  activeContent;
let live = true,
  loading = false;
const restoreSidebar = initSidebar(workspace);
let receivedRuns = false;
function setTheme(isDark) {
  document.documentElement.classList.toggle('dark', isDark);
  const mode = isDark ? 'sun' : 'moon';
  $('#theme').innerHTML = icon(mode);
  for (const run of runs) {
    if (!runSlots.has(run.id)) runSlots.set(run.id, runSlots.size);
    Object.assign(run, defaultStyle(runSlots.get(run.id), isDark));
  }
}
const inEditor = params.get('embed') === 'vscode' && window.parent !== window;
const hostScheme = matchMedia('(prefers-color-scheme: dark)');
const requestedTheme = params.get('theme');
function theme() {
  const preferred = inEditor || !requestedTheme ? hostScheme.matches : requestedTheme === 'dark';
  const dark = workspace.data.dark ?? preferred;
  setTheme(dark);
  // The surrounding webview paints VS Code's exact editor color. Keep a
  // matching canvas when a saved workspace explicitly uses the opposite mode.
  document.documentElement.classList.toggle('in-editor', inEditor && dark === hostScheme.matches);
}
if (inEditor) {
  hostScheme.addEventListener('change', () => {
    theme();
    if (workspace.data.dark == null) render('live');
  });
}
$('#theme').onclick = () => {
  workspace.data.dark = !document.documentElement.classList.contains('dark');
  theme();
  change();
};

function notice(message, type) {
  const node = $('#notice');
  node.hidden = !message;
  node.replaceChildren(message);
  function action(title, fn) {
    const link = element('button', 'link', title);
    link.onclick = fn;
    node.append(link);
  }
  if (type === 'retry') action(t('Retry'), () => workspace.flush());
  if (type === 'conflict' || type === 'load') {
    async function reload(copy) {
      const mine = workspace.view;
      try {
        await workspace.load();
        if (copy) {
          mine.name = t('{0} (copy)', viewName(mine));
          workspace.data.views.push(mine);
          selectView(workspace.data.views.length - 1);
        } else {
          resetZoom();
          loadView();
        }
      } catch (error) {
        notice(error.message, 'load');
      }
    }
    action(t('Load saved views'), () => reload(false));
    action(t('Save mine as a copy'), () => reload(true));
  }
}
window.addEventListener('pagehide', () => workspace.flush());
document.addEventListener('visibilitychange', () => {
  if (document.hidden) workspace.flush();
  else if (live) refresh();
});

function loadView() {
  restoreSidebar();
  applyLanguage();
  search.value = '';
  $('main').scrollTop = 0;
  theme();
  render();
}
function selectView(index) {
  workspace.data.active = index;
  resetZoom();
  workspace.changed();
  loadView();
}

function viewName(view) {
  return view.name === 'Overview' && !view.named ? t(view.name) : view.name;
}

$('#views').onclick = event => {
  const { views, active } = workspace.data;
  const names = views.map(viewName);
  function add(title, source) {
    askName(title, source ? t('{0} copy', viewName(source)) : '', names, name => {
      const view = source ? structuredClone(source) : newView(name, false);
      view.name = name;
      view.named = true;
      views.push(view);
      selectView(views.length - 1);
    });
  }
  popup(event.currentTarget, [
    t('Workspace views'),
    ...views.map((v, i) => [viewName(v), () => selectView(i), i === active]),
    t('Manage'),
    [t('New blank view'), () => add(t('New view'))],
    [t('Duplicate view'), () => add(t('Duplicate view'), workspace.view)],
    [
      t('Rename view'),
      () =>
        askName(
          t('Rename view'),
          viewName(workspace.view),
          names.filter((_, i) => i !== active),
          name => {
            workspace.view.name = name;
            workspace.view.named = true;
            change();
          },
        ),
    ],
    views.length > 1 && [
      t('Delete view'),
      () => {
        promptAction(t('Delete view'), t('Delete'), element('p', '', viewName(workspace.view)), () => {
          views.splice(active, 1);
          selectView(Math.max(0, active - 1));
        });
      },
    ],
  ]);
};

function updateLayout() {
  const view = workspace.view;
  $('#automatic').checked = view.automatic;
  $('#restorePanels').hidden = !view.omitted.length;
  const depth = $('#depth');
  depth.closest('label').hidden = !view.automatic;
  const current = view.metricDepth ?? 1;
  const levels = Math.max(metricLevels(automatic), current === 'all' ? 1 : current);
  depth.replaceChildren();
  for (let i = 1; i <= levels; i++) depth.add(new Option(t('Level {0}', i), i));
  depth.add(new Option(t('Deepest'), 'all'));
  depth.value = current;
}

$('#depth').onchange = event => {
  const value = event.target.value;
  setMetricDepth(workspace.view, automatic, value === 'all' ? 'all' : Number(value));
  $('main').scrollTop = 0;
  change('content');
};
$('#automatic').onchange = event => {
  workspace.view.automatic = event.target.checked;
  updateLayout();
  change('content');
};
$('#restorePanels').onclick = () => {
  workspace.view.omitted = [];
  workspace.view.automatic = true;
  updateLayout();
  change('content');
};
function currentSections() {
  const view = workspace.view;
  return sectionTree(view, buildPanels(view, automatic)).names;
}
$('#addSection').onclick = () => {
  preferences.hidePopover();
  askName(t('New section'), '', currentSections(), name => {
    addSection(workspace.view, name);
    expandSection(workspace.view, name);
    search.value = '';
    $('main').scrollTop = 0;
    change('content');
  });
};
function foldAll(collapsed) {
  const target = folds();
  target.collapsed = collapsed ? currentSections() : [];
  preferences.hidePopover();
  change(target === searchFolds ? 'paint' : 'content');
}
$('#expandAll').onclick = () => foldAll(false);
$('#collapseAll').onclick = () => foldAll(true);

function change(scope) {
  if (scope !== 'paint') workspace.changed();
  if (scope !== 'save') render(scope || 'all');
}

function render(scope = 'all') {
  const view = workspace.view;
  const items = prepareRuns(runs, view, document.documentElement.classList.contains('dark'));
  const selected = visibleRuns(items, view);
  const chartData = { runs: items, selected, automatic };
  const query = search.value.trim();
  if (scope === 'all' || scope === 'live') {
    dismissMenu();
    $('#viewName').textContent = viewName(view);
    for (const btn of document.querySelectorAll('nav button')) {
      if (btn.dataset.view === view.tab) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    }
    const charts = view.tab === 'metrics';
    $('#chartTools').hidden = !charts;
    search.placeholder = {
      metrics: t('Search metrics'),
      media: t('Search media'),
      runs: t('Search runs'),
      logs: t('Search logs'),
      table: t('Search fields'),
    }[view.tab];
    search.setAttribute('aria-label', search.placeholder);
    sidebar($('#runSidebar'), items, view, change, highlightRuns);
    if (charts) {
      if (scope === 'live' && activeContent?.update?.(chartData)) return;
      controls(
        $('#settings'),
        settings(view),
        namesOf(runs, 'metrics'),
        (key, value) => {
          view.settings[key] = value;
          if (key === 'x' || key === 'syncZoom') resetZoom();
          if (key === 'syncHover') unlockCursor();
          change('content');
        },
        { x: $('#quick'), smoothing: $('#smoothing') },
      );
    }
  }
  if (
    scope === 'live' &&
    ['media', 'logs'].includes(view.tab) &&
    activeContent?.update?.(selected, query, view)
  )
    return;
  const mounted = activeContent?.();
  activeContent = null;
  content.replaceChildren();
  if (!receivedRuns) {
    if (!$('#status').textContent) content.append(element('div', 'empty', t('Reading logs…')));
    return;
  }
  if (view.tab === 'runs') runTable(content, items, view, query, change);
  if (view.tab === 'logs') activeContent = logs(content, selected, view, query, change);
  if (view.tab === 'table') compare(content, selected, view, query, change);
  if (view.tab === 'media') activeContent = renderMedia(content, selected, query, view, change);
  if (view.tab === 'metrics') activeContent = dashboard(view, chartData, query, change, folds(), mounted);
}

$('#close').onclick = () => $('#expanded').close();
const preferences = $('#preferences');
function positionSettings() {
  const box = $('#display').getBoundingClientRect();
  preferences.style.top = box.bottom + 6 + 'px';
  preferences.style.right = Math.max(8, Math.min(innerWidth - 344, innerWidth - box.right)) + 'px';
  preferences.style.maxHeight = Math.max(100, innerHeight - box.bottom - 16) + 'px';
}
preferences.onbeforetoggle = event => {
  if (event.newState === 'open') {
    updateLayout();
    positionSettings();
  }
};
window.addEventListener('resize', () => {
  if (preferences.matches(':popover-open')) positionSettings();
});
$('#reset').onclick = () => {
  workspace.view.settings = {};
  resetZoom();
  change();
};
search.oninput = () => {
  searchFolds.collapsed = [];
  render('content');
};
for (const button of document.querySelectorAll('nav button')) {
  button.onclick = () => {
    unlockCursor();
    workspace.view.tab = button.dataset.view;
    workspace.changed();
    loadView();
  };
}
document.addEventListener('keydown', event => {
  if (event.defaultPrevented) return;
  if (event.key === 'Escape' && !$('dialog[open], :popover-open')) unlockCursor();
  if (
    event.key === '/' &&
    !$('dialog[open]') &&
    !event.target.matches('input,textarea,select,[contenteditable]')
  ) {
    event.preventDefault();
    search.focus();
  }
});

function busy() {
  return (
    document.body.classList.contains('resizing-side') ||
    chartsBusy() ||
    $('#runs.dragging, .run-grid th.dragging, .plot canvas:active') ||
    !$('#menu').hidden ||
    $('dialog[open]:not(#expanded, .media-dialog)') ||
    $(':popover-open') ||
    $('select:is(:active, :open)')
  );
}
async function refresh(manual = false, ready) {
  if (loading || (!manual && busy())) return;
  loading = true;
  $('#refresh').classList.add('refreshing');
  try {
    const [response] = await Promise.all([
      etag ? fetch('api/runs?delta=1', { headers: { 'If-None-Match': etag } }) : fetch('api/runs'),
      ready,
    ]);
    if (response.status === 304 && workspace.view.tab === 'logs') activeContent?.refresh();
    if (response.status !== 304) {
      if (!response.ok) throw new Error(response.statusText);
      const data = await response.json();
      if (runs.length && !manual && busy()) return;
      $('#source').textContent = $('#source').title = data.title;
      document.title = data.title + ' · Train Viewer';
      receivedRuns = true;
      if (data.order) {
        const current = new Map(runs.map(run => [run.id, run]));
        for (const run of data.runs) current.set(run.id, run);
        runs = data.order.map(id => current.get(id));
      } else {
        runs = data.runs;
      }
      automatic = autoPanels(runs);
      theme();
      render('live');
      etag = response.headers.get('ETag');
    }
    $('#status').textContent = runs
      .filter(r => r.error)
      .map(r => r.name + ' · ' + t(r.error))
      .join(' / ');
  } catch (error) {
    if (!receivedRuns) content.replaceChildren();
    $('#status').textContent = t('Unable to refresh') + ' · ' + error.message;
    console.error(error);
  } finally {
    loading = false;
    $('#refresh').classList.remove('refreshing');
  }
}
function updateLive() {
  $('#live').classList.toggle('paused', !live);
  $('#live span').textContent = live ? t('Live') : t('Paused');
  $('#live').setAttribute('aria-label', $('#live span').textContent);
  $('#live').title = live ? t('Pause automatic updates') : t('Resume automatic updates');
}

$('#live').onclick = () => {
  live = !live;
  updateLive();
  if (live) refresh();
};
$('#refresh').onclick = () => refresh(true);
applyLanguage();
theme();
const ready = workspace
  .load()
  .catch(error => notice(error.message, 'load'))
  .then(loadView);
await refresh(true, ready);
setInterval(() => {
  if (live && !document.hidden) refresh();
}, 3000);
