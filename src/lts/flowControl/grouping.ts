import type { FlowPoint } from './history';
import type { FlowSummaryGroup } from './model';

export type FlowMetric = 'requests' | 'attempts' | 'waiting';
export type FlowGroupBy = 'model' | 'account' | 'key' | 'provider';
export const FLOW_GROUPS: FlowGroupBy[] = ['model', 'account', 'key', 'provider'];
export const MAX_FLOW_LINES = 8;
export const OTHER_FLOW_LINE = 'other';

export function flowGroupValue(row: FlowSummaryGroup, dimension: FlowGroupBy): string {
  return JSON.stringify(dimension === 'model'
    ? [row.stage, row.provider ?? '', row.model ?? '']
    : [dimension === 'key' ? row.key || 'anonymous' : row[dimension] ?? '']);
}

function metricValue(row: FlowSummaryGroup, metric: FlowMetric): number {
  if (metric === 'waiting') return row.waiting;
  return row.stage === (metric === 'requests' ? 'request' : 'attempt') ? row.active : 0;
}

export function aggregateFlowPoint(
  point: FlowPoint, metric: FlowMetric, dimension: FlowGroupBy,
): Map<string, number> | null {
  const breakdown = point.breakdown;
  const omittedKey = metric === 'requests' ? 'active-requests' : metric === 'attempts' ? 'active-attempts' : 'waiting';
  // Missing or truncated data cannot produce an exact line count for this view.
  if (!breakdown || breakdown.view !== dimension || breakdown.omitted[omittedKey] > 0) return null;
  const values = new Map<string, number>();
  for (const row of breakdown.groups) {
    const count = metricValue(row, metric);
    if (!count) continue;
    const id = flowGroupValue(row, dimension);
    values.set(id, (values.get(id) ?? 0) + count);
  }
  return values;
}

export function buildFlowSeries(
  history: FlowPoint[], metric: FlowMetric, dimension: FlowGroupBy,
  selected: string[] | null = null,
) {
  const samples = history.map(point => aggregateFlowPoint(point, metric, dimension));
  const scores = new Map<string, number>();
  const peaks = new Map<string, number>();
  for (const sample of samples) {
    for (const [id, count] of sample ?? []) {
      scores.set(id, (scores.get(id) ?? 0) + count);
      peaks.set(id, Math.max(peaks.get(id) ?? 0, count));
    }
  }
  const ranked = [...scores.keys()].sort((a, b) => (scores.get(b)! - scores.get(a)!) || a.localeCompare(b));
  const visible = selected === null ? ranked.slice(0, MAX_FLOW_LINES) : [...new Set(selected)].slice(0, MAX_FLOW_LINES);
  const visibleSet = new Set(visible);
  const other = selected === null && ranked.some(id => !visibleSet.has(id));
  const ids = [...visible, ...(other ? [OTHER_FLOW_LINE] : [])];
  const latest = samples[samples.length - 1];
  const incomplete = samples.filter(sample => sample === null).length;
  const series = ids.map(id => ({
    id,
    values: samples.map(sample => {
      if (sample === null) return null;
      if (id !== OTHER_FLOW_LINE) return sample.get(id) ?? 0;
      let total = 0;
      for (const [key, count] of sample) if (!visibleSet.has(key)) total += count;
      return total;
    }),
  }));
  return {
    visible, options: ranked, incomplete, series,
    // Only complete snapshots can establish a zero. Missing samples never lower a peak.
    reading(id: string) {
      if (id === OTHER_FLOW_LINE) {
        const values = series.find(line => line.id === id)?.values ?? [];
        const known = values.filter((value): value is number => value !== null);
        return { current: values[values.length - 1] ?? null, peak: known.length ? Math.max(...known) : null };
      }
      return {
        current: latest ? latest.get(id) ?? 0 : null,
        peak: incomplete < samples.length ? peaks.get(id) ?? 0 : null,
      };
    },
  };
}

// Retain each visible line's slot across reordering and selection changes. Reclaim
// inactive slots only when needed, keeping the palette bounded even on a long stream.
export function assignFlowSlots(previous: string[], visible: string[]) {
  if (visible.every(id => previous.includes(id))) return previous;
  const slots = previous.slice();
  for (const id of visible) {
    if (slots.includes(id)) continue;
    if (slots.length < MAX_FLOW_LINES) slots.push(id);
    else slots[slots.findIndex(old => !visible.includes(old))] = id;
  }
  return slots;
}

export function flowChartPoints(history: FlowPoint[], values: Array<number | null>) {
  const points: Array<{ x: number; y: number | null }> = [];
  history.forEach(({ sampledAt, breakBefore }, index) => {
    const x = sampledAt - history[0].sampledAt;
    // Chart-only separator. Leave the actual readings and both ends of a pause intact.
    if (index && breakBefore) points.push({ x: (points[points.length - 1].x + x) / 2, y: null });
    points.push({ x, y: values[index] });
  });
  return points;
}
