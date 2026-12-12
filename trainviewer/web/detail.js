import { chartKeys, metricKey } from './series.js';

// Only load the inputs used by this panel, including metrics referenced by the Y formula.
export function detailRequest(runs, spec) {
  const keys = new Set(chartKeys(runs, spec));
  for (const match of (spec.yExpr || '').matchAll(/\$\{([^{}]+)\}/g)) keys.add(match[1].trim());
  const builtin = ['step', 'time', 'wall'].includes(spec.x);
  if (!builtin) keys.add(metricKey(spec.x));
  const axis = builtin ? spec.x : 'metric:' + metricKey(spec.x);
  return { axis, keys, sampled: run => run.sampled?.some(key => keys.has(key)) };
}

export async function loadDetail(runs, request, [low, high], signal) {
  return Promise.all(runs.map(async run => {
    if (!request.sampled(run)) return run;
    const params = new URLSearchParams({ id: run.id, axis: request.axis, low, high });
    for (const key of request.keys) if (Object.hasOwn(run.metrics, key)) params.append('key', key);
    const response = await fetch('api/window?' + params, { signal });
    if (!response.ok) throw new Error(response.statusText);
    const data = await response.json();
    // Keep sparse series outside this block available for interpolation.
    return { ...run, metrics: { ...run.metrics, ...data.metrics },
      sampled: [...run.sampled.filter(k => !Object.hasOwn(data.metrics, k)), ...data.sampled] };
  }));
}
