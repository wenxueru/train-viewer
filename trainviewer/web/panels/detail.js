import { chartKeys, metricKey } from '../charts/series.js';

// Only load the inputs used by this panel, including metrics referenced by the Y formula.
export function detailRequest(runs, spec) {
  const ys = chartKeys(runs, spec);
  const keys = new Set(ys);
  for (const match of (spec.yExpr || '').matchAll(/\$\{([^{}]+)\}/g)) keys.add(match[1].trim());
  const builtin = ['step', 'time', 'wall'].includes(spec.x);
  if (!builtin) keys.add(metricKey(spec.x));
  const axis = builtin ? spec.x : 'metric:' + metricKey(spec.x);
  function sampled(run) {
    if (!run.sampled?.some(key => keys.has(key))) return false;
    return ys.some(
      key =>
        Object.hasOwn(run.metrics, key) || (key.startsWith('config:') && run.config?.[key.slice(7)] != null),
    );
  }
  return { axis, keys, sampled };
}

async function readWindow(run, params, keys, signal) {
  for (const key of keys) if (Object.hasOwn(run.metrics, key)) params.append('key', key);
  const response = await fetch('api/window?' + params, { signal });
  if (!response.ok) throw new Error(response.statusText);
  const data = await response.json();
  // Keep sparse series outside this block available for interpolation.
  return {
    ...run,
    metrics: { ...run.metrics, ...data.metrics },
    sampled: [...run.sampled.filter(k => !Object.hasOwn(data.metrics, k)), ...data.sampled],
  };
}

// Linked panels request the same log interval together. Read it once per run.
export function detailLoader(runs) {
  const pending = new Map();
  function loadRun(run, request, [low, high], signal) {
    if (!request.sampled(run)) return run;
    const params = new URLSearchParams({ id: run.id, axis: request.axis, low, high });
    const key = params.toString();
    let batch = pending.get(key);
    if (!batch || batch.controller.signal.aborted) {
      const controller = new AbortController();
      const keys = new Set();
      const result = Promise.resolve().then(() => {
        if (pending.get(key) === batch) pending.delete(key);
        controller.signal.throwIfAborted();
        return readWindow(run, params, keys, controller.signal);
      });
      batch = { keys, result, controller, users: 0 };
      pending.set(key, batch);
    }
    for (const metric of request.keys) batch.keys.add(metric);
    batch.users++;
    signal.addEventListener(
      'abort',
      () => {
        if (--batch.users === 0) batch.controller.abort();
      },
      { once: true },
    );
    return batch.result;
  }
  return async (request, range, signal) => {
    signal.throwIfAborted();
    return Promise.all(runs.map(run => loadRun(run, request, range, signal)));
  };
}
