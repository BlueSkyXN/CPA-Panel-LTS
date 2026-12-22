import { isRecord } from '@/utils/helpers';
import { apiClient } from './client';
import { putConfigValue, readConfigSnapshot, type ConfigSnapshot } from './configValue';
import { queryResourceDirectory, type ResourceReport } from './resourceDiagnostics';

const path = '/config/access/resource-allowlists';
export const resourceKinds = ['models', 'auth-files', 'upstream-api-keys'] as const;
export type ResourceKind = (typeof resourceKinds)[number];
export interface ResourceRule {
  kind: ResourceKind;
  name: string;
  refs: string[];
}
export interface ResourceSnapshot extends ConfigSnapshot<ResourceRule[]> {
  generation: number;
  keys: ResourceReport['keys'];
  credentialIds: string[];
  directoryPartial: boolean;
}

export const normalized = (text: string) => text.trim().toLowerCase();
export const validKeyRef = (ref: unknown): ref is string =>
  typeof ref === 'string' && /^[a-f0-9]{64}$/i.test(ref.trim());

export function validResourceName(kind: ResourceKind, name: string) {
  const id = normalized(name);
  if (!id || /[*?\p{Cc}]/u.test(id)) return false;
  if (kind === 'auth-files') return /^[^/\\]+\.json$/.test(id);
  if (kind === 'upstream-api-keys') return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(id);
  return true;
}

// 整段替换时，遇到无法完整表示的字段就停止编辑，避免保存时丢失规则。
export function parseResourceRules(value: unknown): ResourceRule[] {
  const invalid = () => new Error('Invalid resource allowlists');
  if (!isRecord(value) || Object.keys(value).some((key) => !resourceKinds.some((k) => k === key))) {
    throw invalid();
  }
  const rules: ResourceRule[] = [];
  for (const kind of resourceKinds) {
    if (!Object.prototype.hasOwnProperty.call(value, kind)) continue;
    const group = value[kind];
    if (!isRecord(group)) throw invalid();
    const names = new Set<string>();
    for (const [name, refs] of Object.entries(group)) {
      if (
        !validResourceName(kind, name) ||
        names.has(normalized(name)) ||
        !Array.isArray(refs) ||
        !refs.every(validKeyRef)
      )
        throw invalid();
      names.add(normalized(name));
      rules.push({ kind, name, refs });
    }
  }
  return rules;
}

function payload(rules: ResourceRule[]) {
  const result: Partial<Record<ResourceKind, Record<string, string[]>>> = {};
  for (const kind of resourceKinds) {
    const rows = rules.filter((row) => row.kind === kind);
    if (rows.length) result[kind] = Object.fromEntries(rows.map(({ name, refs }) => [name, refs]));
  }
  return result;
}

function checkGeneration(generation: number) {
  if (!apiClient.isCurrentConnection(generation)) {
    throw new DOMException('Management connection changed', 'AbortError');
  }
}

export async function loadResourceAccess(): Promise<ResourceSnapshot> {
  const generation = apiClient.getConnectionGeneration();
  const { value, revision } = await readConfigSnapshot<unknown>(path, {});
  checkGeneration(generation);
  const rules = parseResourceRules(value);
  const catalog = await queryResourceDirectory(revision);
  checkGeneration(generation);
  return {
    generation,
    revision,
    value: rules,
    keys: catalog.keys,
    credentialIds: catalog.credential_ids,
    directoryPartial: catalog.partial,
  };
}

export class ResourceReadbackError extends Error {}

export async function saveResourceAccess(snapshot: ResourceSnapshot, rules: ResourceRule[]) {
  checkGeneration(snapshot.generation);
  const data = payload(rules);
  if (!snapshot.revision || parseResourceRules(data).length !== rules.length) {
    throw new Error('Incomplete resource access update');
  }
  await putConfigValue(path, data, snapshot.revision);
  checkGeneration(snapshot.generation);
  // PUT 成功后 ETag 被清空。重新读取并核对，防止将其他编辑者的变更标为已保存。
  try {
    const latest = await loadResourceAccess();
    if (
      latest.value.length === rules.length &&
      latest.value.every(({ kind, name, refs }) => {
        const expected = data[kind]?.[name];
        return (
          Array.isArray(expected) &&
          expected.length === refs.length &&
          refs.every((ref, index) => ref === expected[index])
        );
      })
    )
      return latest;
  } catch {
    checkGeneration(snapshot.generation);
  }
  throw new ResourceReadbackError();
}
