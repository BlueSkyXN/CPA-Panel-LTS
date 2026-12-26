import { isAlias, isMap, isScalar, isSeq, visit, type parseDocument, type YAMLSeq } from 'yaml';
import {
  CORE_FIELDS,
  DESKTOP_TOOLS,
  CORE_FIELD_IDS,
  type CoreFieldId,
  type CoreFieldSpec,
  type CoreFieldValues,
} from '@/types/coreConfigFields';
import type { VisualConfigValidationErrors } from '@/types/visualConfig';

type ConfigDocument = ReturnType<typeof parseDocument>;
export type FallbackDraft = { from: string; targets: string };
export const fallbackRows = (value: string): FallbackDraft[] => (value ? JSON.parse(value) : []);
export const listLines = (value: string) =>
  value === '[]'
    ? []
    : value
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean);

function readList(node: unknown): string | null {
  if (!isSeq(node)) return null;
  const lines: string[] = [];
  for (const item of node.items) {
    if (
      !isScalar(item) ||
      typeof item.value !== 'string' ||
      !item.value.trim() ||
      item.value.trim() !== item.value ||
      /[\r\n]/.test(item.value) ||
      item.value === '[]'
    )
      return null;
    lines.push(item.value);
  }
  return lines.join('\n') || '[]';
}

// 表单会重建整个序列，无法可靠地把行内注释或锚点分配给增删、重排后的条目。
function requiresSourceEditor(sequence: YAMLSeq): boolean {
  let locked = false;
  visit(sequence, {
    Node(_, node) {
      if (isAlias(node) || node.anchor || node.tag || node.comment || node.commentBefore) {
        locked = true;
        return visit.BREAK;
      }
    },
  });
  return locked;
}

function readValue(doc: ConfigDocument, spec: CoreFieldSpec): string | null {
  const path = spec.path.split('.');
  for (let i = 1; i < path.length; i++) {
    const parent = doc.getIn(path.slice(0, i), true);
    if ((isMap(parent) || isScalar(parent)) && (parent.anchor || parent.tag)) return null;
    if (parent !== undefined && !isMap(parent) && !(isScalar(parent) && parent.value === null))
      return null;
  }
  const node = doc.getIn(path, true);
  if (node === undefined) return '';
  if (isSeq(node) && requiresSourceEditor(node)) return null;
  if (isScalar(node) && (node.anchor || node.tag)) return null;
  if (spec.kind === 'list' || spec.kind === 'triggers' || spec.kind === 'tools') {
    const raw = readList(node);
    if (
      spec.kind === 'tools' &&
      raw &&
      listLines(raw).some((item) => !DESKTOP_TOOLS.includes(item))
    )
      return null;
    if (
      spec.kind === 'triggers' &&
      raw &&
      listLines(raw).some((item) => !['capacity', 'usage-limit'].includes(item))
    )
      return null;
    return raw;
  }
  if (spec.kind === 'mappings') {
    if (!isSeq(node)) return null;
    const rows: FallbackDraft[] = [];
    for (const item of node.items) {
      if (!isMap(item) || item.items.length !== 2) return null;
      const from = item.get('from');
      const targets = readList(item.get('to', true));
      if (typeof from !== 'string' || /[\r\n]/.test(from) || !targets || targets === '[]')
        return null;
      rows.push({ from, targets });
    }
    return JSON.stringify(rows);
  }
  if (!isScalar(node)) return null;
  const value = node.value;
  if (value === null) return '';
  if (spec.kind === 'boolean') return typeof value === 'boolean' ? String(value) : null;
  if (['integer', 'port', 'ratio'].includes(spec.kind)) {
    if (typeof value !== 'number') return null;
    if (spec.kind !== 'ratio' && !Number.isSafeInteger(value)) return null;
    return String(value);
  }
  if (typeof value !== 'string' || (spec.kind !== 'multiline' && /[\r\n]/.test(value))) return null;
  if (spec.choices && value && !spec.choices.includes(value)) return null;
  return value;
}

export function readCoreFields(doc: ConfigDocument): CoreFieldValues {
  return Object.fromEntries(
    CORE_FIELD_IDS.map((id) => [id, readValue(doc, CORE_FIELDS[id])])
  ) as CoreFieldValues;
}

const durationUnits: Record<string, number> = {
  ns: 1e-6,
  us: 0.001,
  µs: 0.001,
  μs: 0.001,
  ms: 1,
  s: 1000,
  m: 60000,
  h: 3600000,
};
const durationPattern = /(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g;
const milliseconds = (value: string) =>
  [...value.matchAll(durationPattern)].reduce(
    (sum, [, amount, unit]) => sum + Number(amount) * durationUnits[unit],
    0
  );
function validDuration(id: CoreFieldId, value: string) {
  if (
    id === 'codexStreamBootstrapTimeout' &&
    /^(0|0s|none|off|disabled|never|unlimited)$/i.test(value)
  )
    return true;
  if (id === 'antigravityTosPauseWindow' && /^(0|off|false|none|disabled)$/i.test(value))
    return true;
  const pieces = [...value.matchAll(durationPattern)];
  if (pieces.map((match) => match[0]).join('') !== value) return false;
  const ms = milliseconds(value);
  if (ms < 1e-6 || ms > 9223372036854.775) return false;
  if (id === 'concurrencyBusyRetryMin' || id === 'concurrencyBusyRetryMax')
    return Number.isInteger(ms);
  if (id === 'kvStoreSyncInterval') return ms >= 100;
  if (id === 'kvStoreThoughtSignatureTtl') return ms >= 1000 && ms % 1000 === 0;
  return true;
}

export function validateCoreFields(values: CoreFieldValues, dirty: ReadonlySet<string>) {
  const errors: VisualConfigValidationErrors = {};
  for (const id of CORE_FIELD_IDS) {
    if (!dirty.has(id)) continue;
    const raw = values[id];
    if (raw === null) {
      errors[id] = 'core_unsupported';
      continue;
    }
    if (!raw) continue;
    const spec: CoreFieldSpec = CORE_FIELDS[id];
    const value = raw.trim();
    if (id === 'claudeHeaderDefaultsMinNativeVersion') {
      if (!/^\d+\.\d+\.\d+$/.test(value)) errors[id] = 'core_native_version';
    } else if (spec.kind === 'integer' || spec.kind === 'port') {
      if (!/^-?\d+$/.test(value)) errors[id] = 'integer';
      else if (!Number.isSafeInteger(Number(value))) errors[id] = 'unsafe_integer_use_source';
      else {
        const n = Number(value);
        const min =
          id === 'antigravityGzipRequestMinBytes'
            ? -1
            : spec.path.endsWith('max-idle-conns-per-host')
              ? -Infinity
              : 0;
        if (
          n < min ||
          (spec.kind === 'port' && n > 65535) ||
          (id === 'routingCooldownStatusCode' && n !== 0 && (n < 400 || n > 599))
        )
          errors[id] = 'core_range';
      }
    } else if (
      spec.kind === 'ratio' &&
      (!/^(0(?:\.\d*)?|\.\d+)$/.test(value) || Number(value) >= 1)
    )
      errors[id] = 'core_range';
    else if (spec.kind === 'duration' && !validDuration(id, value)) errors[id] = 'core_duration';
    else if (spec.kind === 'boolean' && !['true', 'false'].includes(raw))
      errors[id] = 'core_unsupported';
    else if (spec.choices && !spec.choices.includes(raw)) errors[id] = 'core_unsupported';
    else if (
      spec.kind === 'triggers' &&
      listLines(value).some((item) => !['usage-limit', 'capacity'].includes(item))
    )
      errors[id] = 'core_unsupported';
    else if (spec.kind === 'mappings') {
      const seen = new Set<string>();
      for (const row of fallbackRows(raw)) {
        const from = row.from.trim().toLowerCase();
        if (!from || seen.has(from) || !listLines(row.targets).length) errors[id] = 'core_mapping';
        seen.add(from);
      }
    }
  }
  if (dirty.has('codexDesktopToolOverlayEnabled') || dirty.has('codexDesktopToolOverlayTools')) {
    const raw = values.codexDesktopToolOverlayTools;
    const tools = listLines(raw ?? '');
    if (
      (values.codexDesktopToolOverlayEnabled === 'true' && !tools.length) ||
      tools.some((tool) => !DESKTOP_TOOLS.includes(tool))
    ) {
      errors.codexDesktopToolOverlayTools = 'core_tools';
    }
  }
  if (
    values.codexLiveMediaRelayEnabled === 'true' &&
    CORE_FIELD_IDS.some((id) => id.startsWith('codexLiveMediaRelay') && dirty.has(id))
  ) {
    const min = Number(values.codexLiveMediaRelayUdpPortMin);
    const max = Number(values.codexLiveMediaRelayUdpPortMax);
    const sessions = Number(values.codexLiveMediaRelayMaxSessions) || 32;
    if ((min || max) && (!min || !max || max - min + 1 < sessions * 2))
      errors.codexLiveMediaRelayUdpPortMax = 'core_ports';
  }
  if (
    dirty.has('concurrencyMaxLimit') &&
    values.concurrencyMaxLimit &&
    (Number(values.concurrencyMaxLimit) < 1 || Number(values.concurrencyMaxLimit) > 1_000_000)
  ) {
    errors.concurrencyMaxLimit = 'core_range';
  }
  for (const [min, max, left, right, factor] of [
    ['concurrencyReleaseFlushInterval', 'concurrencyReleaseMaxBackoff', '250ms', '2s', 1],
    ['concurrencyBusyRetryMin', 'concurrencyBusyRetryMax', '250ms', '1s', 1],
    ['inFlightSnapshotInterval', 'inFlightStaleAfter', '2s', '10s', 3],
  ] as const) {
    if (!dirty.has(min) && !dirty.has(max)) continue;
    if (milliseconds(values[min] || left) * factor > milliseconds(values[max] || right))
      errors[max] = factor === 3 ? 'core_snapshot' : 'core_delay';
  }
  const bounds = {
    inFlightMaxPartBytes: [1024, 16777216],
    inFlightMaxPartCount: [1, 64],
    inFlightMaxRevisionBytes: [1024, 16777216],
    inFlightMaxAggregateGroups: [1, 100000],
    inFlightMaxDetails: [0, 10000],
    inFlightMaxStringBytes: [1, 256],
  } as const;
  for (const id of Object.keys(bounds) as Array<keyof typeof bounds>) {
    const [min, max] = bounds[id];
    if (dirty.has(id) && values[id] && (Number(values[id]) < min || Number(values[id]) > max))
      errors[id] = 'core_range';
  }
  if (
    ['inFlightMaxPartCount', 'inFlightMaxPartBytes', 'inFlightMaxRevisionBytes'].some((id) =>
      dirty.has(id)
    )
  ) {
    const part = Number(values.inFlightMaxPartBytes || 262144);
    const total = Number(values.inFlightMaxRevisionBytes || 16777216);
    if (total < part || total > part * Number(values.inFlightMaxPartCount || 64))
      errors.inFlightMaxRevisionBytes = 'core_size';
  }
  return errors;
}

function asYamlValue(kind: CoreFieldSpec['kind'], value: string) {
  switch (kind) {
    case 'boolean':
      return value === 'true';
    case 'port':
    case 'integer':
    case 'ratio':
      return Number(value);
    case 'tools':
      return DESKTOP_TOOLS.filter((tool) => listLines(value).includes(tool));
    case 'triggers':
    case 'list':
      return listLines(value);
    case 'mappings':
      return fallbackRows(value).map((row) => ({
        from: row.from.trim(),
        to: listLines(row.targets),
      }));
    case 'multiline':
      return value;
    default:
      return value.trim();
  }
}

export function writeCoreFields(
  doc: ConfigDocument,
  values: CoreFieldValues,
  dirty: ReadonlySet<string>
) {
  if (Object.keys(validateCoreFields(values, dirty)).length)
    throw new Error('Invalid visual field');
  for (const id of CORE_FIELD_IDS) {
    if (!dirty.has(id)) continue;
    const { path, kind } = CORE_FIELDS[id];
    const keys = path.split('.');
    const value = values[id];
    // 如果读取后发生了结构变化，禁止用简化表单覆盖新结构。
    if (value === null || readValue(doc, CORE_FIELDS[id]) === null)
      throw new Error('Unsupported YAML node');
    if (value === '') {
      if (doc.hasIn(keys)) doc.deleteIn(keys);
      continue;
    }
    for (let i = 1; i < keys.length; i++) {
      const parent = keys.slice(0, i);
      if (!isMap(doc.getIn(parent, true))) doc.setIn(parent, doc.createNode({}));
    }
    const previous = doc.getIn(keys, true);
    const next = doc.createNode(asYamlValue(kind, value));
    if (isScalar(previous) || isSeq(previous)) {
      next.comment = previous.comment;
      next.commentBefore = previous.commentBefore;
      next.spaceBefore = previous.spaceBefore;
      next.anchor = previous.anchor;
    }
    doc.setIn(keys, next);
  }
}
