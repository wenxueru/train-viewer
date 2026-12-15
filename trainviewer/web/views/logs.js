import { t } from '../i18n.js';
import { element, empty, icon } from '../ui.js';

function highlight(node, line, query) {
  const index = query ? line.toLowerCase().indexOf(query.toLowerCase()) : -1;
  if (index < 0) node.textContent = line;
  else
    node.append(
      line.slice(0, index),
      element('mark', '', line.slice(index, index + query.length)),
      line.slice(index + query.length),
    );
}

export function logs(container, runs, view, query, change) {
  if (!runs.length)
    return empty(t('No runs selected'), t('Check your filters and select a run in the sidebar.'));
  const tools = element('div', 'run-comparison log-tools');
  const run = element('select', '');
  run.setAttribute('aria-label', t('Run'));
  for (const item of runs) run.add(new Option(item.displayName, item.id));
  if (runs.some(item => item.id === view.logRun)) run.value = view.logRun;
  const channel = element('select', '');
  channel.setAttribute('aria-label', t('Output'));
  for (const value of ['', 'stdout', 'stderr', 'text', 'output'])
    channel.add(new Option(value || t('All output'), value));
  channel.value = view.logChannel || '';
  const sheet = element('div', 'sheet transcript');
  const count = element('span', 'log-count');
  const previous = element('button', 'link', '‹');
  const next = element('button', 'link', '›');
  const latest = element('button', 'link', t('Latest'));
  previous.title = t('Previous page');
  next.title = t('Next page');
  tools.append(run, channel, element('div', 'spacer'), count, previous, next, latest);
  container.append(tools, sheet);
  let controller, offset, displayed;
  async function load(refresh = false) {
    // Polling must not cancel slow reads or shift the transcript under a reader.
    const atBottom = () => sheet.scrollHeight - sheet.clientHeight - sheet.scrollTop < 8;
    if (refresh && (controller || (offset == null && !atBottom()))) return;
    clearTimeout(timer);
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const params = new URLSearchParams({ id: run.value, channel: channel.value, q: query });
    if (offset != null) params.set('start', offset);
    try {
      const response = await fetch('api/logs?' + params, { signal });
      if (!response.ok) throw new Error(response.statusText);
      const { lines, start, total, size } = await response.json();
      if (signal.aborted) return;
      if (start && !lines.length) {
        offset = undefined;
        return load();
      }
      if (refresh && offset == null && !atBottom()) return;
      const end = start + lines.length;
      previous.disabled = !start;
      next.disabled = end >= total;
      previous.onclick = () => {
        offset = Math.max(0, start - size);
        load();
      };
      next.onclick = () => {
        offset = end + size >= total ? undefined : end;
        load();
      };
      count.textContent = total ? start + 1 + '–' + end + ' / ' + total : '';
      if (
        refresh &&
        displayed?.length === lines.length &&
        lines.every((row, i) => row.every((field, j) => displayed[i][j] === field))
      )
        return;
      displayed = lines;
      const position = sheet.scrollTop;
      const fragment = document.createDocumentFragment();
      for (const [number, stream, line] of lines) {
        const row = element('div', 'log-line ' + stream);
        const text = element('span', '');
        highlight(text, line, query);
        row.append(element('span', 'log-number', number), element('span', 'log-stream', stream), text);
        fragment.append(row);
      }
      if (!lines.length) {
        const message = element('div', 'empty');
        message.innerHTML = icon('terminal');
        message.append(t(query || channel.value ? 'No matches' : 'No console output recorded'));
        fragment.append(message);
      }
      sheet.replaceChildren(fragment);
      sheet.scrollTop = offset == null ? sheet.scrollHeight : refresh ? position : 0;
    } catch (error) {
      if (signal.aborted) return;
      displayed = undefined;
      sheet.replaceChildren(element('div', 'empty', t('Unable to refresh')));
    } finally {
      if (controller?.signal === signal) controller = null;
    }
  }
  latest.onclick = () => {
    offset = undefined;
    load();
  };
  run.onchange = channel.onchange = () => {
    view.logRun = run.value;
    view.logChannel = channel.value;
    change('save');
    latest.click();
  };
  const timer = setTimeout(load, query ? 160 : 0);
  const release = () => {
    clearTimeout(timer);
    controller?.abort();
  };
  release.refresh = () => load(true);
  release.update = items => {
    if (
      items.length !== runs.length ||
      items.some((r, i) => r.id !== runs[i].id || r.displayName !== runs[i].displayName)
    )
      return false;
    release.refresh();
    return true;
  };
  return release;
}
