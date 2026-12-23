import { isRecord } from '@/utils/helpers';
import { ltsExtensionClient } from './client';
import { configRevision } from './configRevision';
import { ifMatch } from './configValue';

export const resourceProtocols = ['any', 'responses', 'chat', 'messages', 'gemini'] as const;
export type ResourceQuery = {
  view?: 'accounts';
  key_ref: string;
  model: string;
  protocol: (typeof resourceProtocols)[number];
  offset: number;
};

export class InvalidResourceReport extends Error {}

function requireField(valid: boolean): asserts valid {
  if (!valid) throw new InvalidResourceReport();
}

function text(value: unknown) {
  requireField(typeof value === 'string');
  return value;
}

function reference(value: unknown) {
  const ref = text(value);
  requireField(/^[a-f0-9]{64}$/i.test(ref));
  return ref;
}

function flag(value: unknown) {
  requireField(typeof value === 'boolean');
  return value;
}

function count(value: unknown) {
  requireField(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function timestamp(value: unknown) {
  const result = text(value);
  requireField(Number.isFinite(Date.parse(result)));
  return result;
}

function list<T>(value: unknown, decode: (item: unknown) => T) {
  requireField(Array.isArray(value));
  return value.map(decode);
}

function flow(value: unknown) {
  if (value === undefined) return;
  requireField(isRecord(value));
  return {
    enabled: flag(value.enabled),
    complete: flag(value.complete),
    can_start: flag(value.can_start),
    matches: list(value.matches, text),
    blocking: list(value.blocking, text),
  };
}

function eligibility(value: Record<string, unknown>) {
  return {
    authorized: flag(value.authorized),
    eligible: flag(value.eligible),
    reason: text(value.reason),
  };
}

function account(value: unknown, accountView: boolean) {
  requireField(isRecord(value));
  return {
    ...eligibility(value),
    modelCounts: accountView
      ? {
          registered: count(value.registered_models),
          authorized: count(value.authorized_models),
          eligible: count(value.eligible_models),
        }
      : undefined,
    ref: reference(value.ref),
    auth_index: value.auth_index === undefined ? undefined : text(value.auth_index),
    provider: text(value.provider),
    auth_kind: text(value.auth_kind),
    reauth_required: flag(value.reauth_required),
    next_retry_at: value.next_retry_at === undefined ? undefined : timestamp(value.next_retry_at),
    targets: list(value.targets, (target) => {
      requireField(isRecord(target));
      return {
        ...eligibility(target),
        model: text(target.model),
        flow: flow(target.flow),
      };
    }),
  };
}

function summary(value: unknown) {
  requireField(isRecord(value));
  return {
    model: text(value.model),
    registered: count(value.registered),
    authorized: count(value.authorized),
    eligible: count(value.eligible),
    cooling: count(value.cooling),
    disabled: count(value.disabled),
    reauth_required: count(value.reauth_required),
    unknown: count(value.unknown),
    next_retry_at: value.next_retry_at === undefined ? undefined : timestamp(value.next_retry_at),
  };
}

function directory(raw: Record<string, unknown>) {
  const keys = list(raw.keys, (item) => {
    requireField(isRecord(item));
    return { ref: reference(item.ref), label: text(item.label) };
  });
  return { keys, credential_ids: list(raw.credential_ids, text), partial: flag(raw.partial) };
}

// 通过同一文件版本绑定权限规则和编号，避免从尚未重载的运行态解析编辑目标。
export async function queryResourceDirectory(revision: string) {
  const client = ltsExtensionClient.captureConnection();
  const response = await client.requestRaw({
    url: '/resource-diagnostics',
    method: 'POST',
    data: { view: 'directory' },
    ...ifMatch(revision),
  });
  requireField(configRevision(response, true) === revision);
  const raw: unknown = response.data;
  requireField(isRecord(raw) && raw.schema_version === 1);
  return directory(raw);
}

function decodeReport(raw: unknown, query: ResourceQuery) {
  requireField(isRecord(raw) && raw.schema_version === 1);
  // 未注册的模型可能不回显，带推理后缀的查询也可能返回规范名。用请求来区分详情和清单。
  requireField(
    raw.key_ref === query.key_ref && raw.protocol === query.protocol && raw.offset === query.offset
  );
  const limit = count(raw.limit);
  requireField(limit > 0 && limit <= 200);
  const models = list(raw.models, summary);
  const accountView = query.view === 'accounts';
  const accounts = list(raw.accounts, (item) => account(item, accountView));
  requireField(
    accountView
      ? raw.model === '' &&
          models.length === 0 &&
          accounts.length <= limit &&
          accounts.every((item) => !item.targets.length)
      : query.model
        ? models.length === 1 && accounts.length <= limit
        : accounts.length === 0 && models.length <= limit
  );
  const catalog = directory(raw);
  requireField(!query.key_ref || catalog.keys.some((item) => item.ref === query.key_ref));
  return {
    ...catalog,
    accountView,
    sampled_at: timestamp(raw.sampled_at),
    model: text(raw.model),
    offset: query.offset,
    limit,
    total: count(raw.total),
    warnings: list(raw.warnings, text),
    models,
    accounts,
    request_flow: flow(raw.request_flow),
  };
}

export type ResourceReport = ReturnType<typeof decodeReport>;

export async function queryResourceDiagnostics(query: ResourceQuery, signal: AbortSignal) {
  return readReport(query, signal, 25);
}

async function readReport(query: ResourceQuery, signal: AbortSignal, limit: number) {
  requireField(!(query.view === 'accounts' && query.model));
  const generation = ltsExtensionClient.getConnectionGeneration();
  const client = ltsExtensionClient.captureConnection();
  const current = () => !signal.aborted && ltsExtensionClient.isCurrentConnection(generation);
  try {
    const raw = await client.post<unknown>(
      '/resource-diagnostics',
      {
        ...(query.view === 'accounts' && { view: query.view }),
        ...(query.key_ref && { key_ref: query.key_ref }),
        ...(query.model && { model: query.model }),
        ...(query.protocol !== 'any' && { protocol: query.protocol }),
        ...(query.offset && { offset: query.offset }),
        limit,
      },
      { signal }
    );
    return current() ? decodeReport(raw, query) : null;
  } catch (error) {
    if (current()) throw error;
    return null;
  }
}

// 权限规则针对整个实例。独立读取全局目录，不继承诊断页的筛选、分页或账号视图。
export async function loadResourceModels(signal: AbortSignal) {
  const names = new Set<string>();
  const generation = ltsExtensionClient.getConnectionGeneration();
  let offset = 0;
  let partial = false;
  // Core 最多索引 8192 个模型，每次最多返回 200 项。
  while (offset < 8192) {
    if (signal.aborted || !ltsExtensionClient.isCurrentConnection(generation)) return null;
    const page = await readReport({ key_ref: '', protocol: 'any', model: '', offset }, signal, 200);
    if (!page) return null;
    for (const { model } of page.models) names.add(model);
    partial ||= page.partial;
    offset += page.models.length;
    if (offset >= page.total || page.models.length < page.limit) {
      return { names: [...names], partial: partial || names.size !== page.total };
    }
  }
  return { names: [...names], partial: true };
}
