import type {
  CacheAttempt, CacheMarker, CachePayload, CacheTrace, CacheTraceLocation, CacheTraceRow,
} from '@/types/cacheDiagnostics';
import { isReserveDecision, readRate } from './cacheDiagnostics';
import { getUsageNonCacheReadInputTokenCount } from '@/utils/usage/cacheTokens';

export function selectedSend(trace?: CacheTrace, at?: CacheTraceLocation) {
  if (!trace) return;
  if (at?.attempt) {
    return trace.attempts.find((item) => item.number === at.attempt &&
      (!at.request_id || item.execution_id === at.request_id));
  }
  if (at?.request_id) {
    return [...trace.attempts].reverse().find((item) => item.execution_id === at.request_id);
  }
  return trace.attempts[trace.attempts.length - 1];
}

// 分子和分母必须来自同一份记录。插件可能在返回前合并多次实际发送的用量。
export function cacheMeasures(source?: Pick<CacheTraceRow, 'cache_observation' | 'input_tokens'>) {
  const read = source?.cache_observation?.read;
  const input = source?.input_tokens;
  const rate = readRate(input, read);
  return {
    input, rate,
    remaining: rate !== null ? getUsageNonCacheReadInputTokenCount({input_tokens: input, cache_read_tokens: read?.value}) : undefined,
  };
}

const sameMarker = (a: CacheMarker | undefined, b: CacheMarker) =>
  a?.path === b.path && a.mode === b.mode && a.ttl === b.ttl;

export function markerChanges(inbound: CachePayload, send: CacheAttempt) {
  const original = inbound.cache_markers;
  const prepared = send.input?.cache_markers;
  const wire = send.request.cache_markers;
  if (!wire) return;
  const rows = wire.items.map((marker) => {
    const samePath = (item: CacheMarker) => item.path === marker.path;
    const entry = original?.items.find(samePath);
    const intermediate = prepared?.items.find(samePath);
    let source = 'wire';
    if (send.plugin_id && prepared && !prepared.truncated && !sameMarker(intermediate, marker)) {
      source = intermediate ? 'plugin_changed' : 'plugin_added';
    } else if (sameMarker(entry, marker) && (!send.input || sameMarker(intermediate, marker))) {
      source = 'client';
    } else if (original && !original.truncated && (!send.plugin_id || sameMarker(intermediate, marker))) {
      source = entry ? 'changed' : 'added';
    }
    return { marker, source };
  });
  // 对照的是具体路径，协议转换可能移动标记，不能据此认定缓存失效。
  if (!wire.truncated) {
    const removed = new Set<string>();
    if (send.plugin_id) {
      for (const marker of prepared?.items ?? []) {
        if (!wire.items.some((item) => item.path === marker.path)) {
          rows.push({ marker, source: 'plugin_missing' });
          removed.add(marker.path);
        }
      }
    }
    for (const marker of original?.items ?? []) {
      if (!removed.has(marker.path) && !wire.items.some((item) => item.path === marker.path)) rows.push({ marker, source: 'missing' });
    }
  }
  return { rows, truncated: wire.truncated || prepared?.truncated || original?.truncated };
}

export function compareSections(before: CachePayload, after: CachePayload) {
  if (!before.known || !after.known || !before.sections || !after.sections) return [];
  const keys = new Set([...Object.keys(before.sections), ...Object.keys(after.sections)]);
  return [...keys].flatMap((key) => {
    const prev = before.sections?.[key], next = after.sections?.[key];
    if ((!prev && before.fields[key]) || (!next && after.fields[key])) return [];
    const from = prev?.count ?? 0, to = next?.count ?? 0;
    const left = prev?.digests ?? [], right = next?.digests ?? [];
    let prefix = 0;
    while (prefix < left.length && prefix < right.length && left[prefix] === right[prefix]) prefix++;
    const same = before.fields[key] && before.fields[key].digest === after.fields[key]?.digest;
    const kind = same ? 'same' : prefix < Math.min(left.length, right.length) ? 'changed'
      : prefix < Math.min(from, to) ? 'limited' : from < to ? 'appended' : from > to ? 'shortened' : 'same';
    return [{ key, from, to, prefix: same ? to : prefix, kind }];
  });
}

export function routeChanges(before: CacheAttempt, after: CacheAttempt) {
  const changes: string[] = [];
  for (const key of ['provider', 'protocol', 'model', 'auth_index'] as const) {
    if (before[key] && after[key] && before[key] !== after[key]) changes.push(key);
  }
  for (const kind of ['pck', 'outbound_session', 'named_cache'] as const) {
    const left = before.cache_references.find((ref) => ref.kind === kind);
    const right = after.cache_references.find((ref) => ref.kind === kind);
    if (left && right) {
      if (left.digest !== right.digest || left.scope !== right.scope) changes.push(kind);
    } else if (before.request.known && after.request.known && (left || right)) {
      changes.push(kind);
    }
  }
  return changes;
}

// 只有策略开关属于整次请求。没有执行或决策标识的其他事件不能分配给任意重试。
export function matchEvents(trace: CacheTrace, send?: CacheAttempt) {
  return trace.events.filter((event) => {
    if (!['account', 'oauth_group', 'cache_key'].includes(event.layer) || isReserveDecision(event)) return false;
    if (!send) return !trace.attempts.length;
    if (event.execution_id) return event.execution_id === send.execution_id;
    if (event.decision_id) return event.decision_id === send.decision_id;
    return event.method === 'session_affinity';
  });
}
