import { isRecord } from '@/utils/helpers';
import { ltsExtensionClient } from './client';

const operations = ['execute', 'stream', 'count'] as const;
const stages = ['selecting', 'queued', 'waiting', 'streaming', 'retrying'] as const;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const digest = /^[0-9a-f]{64}$/;
const authIndex = /^[0-9a-f]{16}$/;
const limit = 100;

export class InvalidLiveSnapshot extends Error {}

function check(valid: boolean): asserts valid {
  if (!valid) throw new InvalidLiveSnapshot();
}

function count(value: unknown) {
  check(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function text(value: unknown, pattern?: RegExp) {
  check(typeof value === 'string' && (!pattern || pattern.test(value)));
  return value;
}

function timestamp(value: unknown) {
  const result = text(value);
  check(Number.isFinite(Date.parse(result)));
  return result;
}

function optional(value: unknown, pattern?: RegExp) {
  return value === undefined || value === '' ? undefined : text(value, pattern);
}

function identity(row: Record<string, unknown>) {
  return {
    provider: optional(row.provider),
    auth_index: optional(row.auth_index, authIndex),
    account_ref: optional(row.account_ref, digest),
  };
}

function request(row: unknown) {
  check(isRecord(row));
  const operation = operations.find((op) => op === row.operation);
  const stage = stages.find((item) => item === row.stage);
  check(operation !== undefined && stage !== undefined);
  check(typeof row.account_changed === 'boolean' && typeof row.model_changed === 'boolean');
  check(row.model_fallback === undefined || typeof row.model_fallback === 'boolean');
  return {
    ...identity(row),
    id: text(row.id, uuid),
    diagnostics_id: optional(row.diagnostics_id, digest),
    model: optional(row.model),
    upstream_model: optional(row.upstream_model),
    operation,
    stage,
    account_changed: row.account_changed,
    model_changed: row.model_changed,
    model_fallback: row.model_fallback === true,
    started_at: timestamp(row.started_at),
    elapsed_ms: count(row.elapsed_ms),
    attempts: count(row.attempts),
    bytes: count(row.bytes),
    first_byte_ms: row.first_byte_ms === undefined ? undefined : count(row.first_byte_ms),
    ttft_ms: row.ttft_ms === undefined ? undefined : count(row.ttft_ms),
    ttfa_ms: row.ttfa_ms === undefined ? undefined : count(row.ttfa_ms),
    last_activity_ms: row.last_activity_ms === undefined ? undefined : count(row.last_activity_ms),
  };
}

function account(row: unknown) {
  check(isRecord(row));
  return {
    ...identity(row),
    account_ref: text(row.account_ref, digest),
    active: count(row.active),
  };
}

export function decodeLiveSnapshot(raw: unknown) {
  check(isRecord(raw) && raw.schema_version === 1 && typeof raw.partial === 'boolean');
  const total = count(raw.total);
  const activeAccounts = count(raw.active_accounts);
  check(Array.isArray(raw.requests) && raw.requests.length <= Math.min(total, limit));
  check(Array.isArray(raw.accounts) && raw.accounts.length <= Math.min(activeAccounts, 200));
  const requests = raw.requests.map(request);
  const accounts = raw.accounts.map(account);
  check(new Set(requests.map((row) => row.id)).size === requests.length);
  check(new Set(accounts.map((row) => row.account_ref)).size === accounts.length);
  check(raw.partial || (requests.length === total && accounts.length === activeAccounts));
  return {
    sampled_at: timestamp(raw.sampled_at),
    total,
    active_accounts: activeAccounts,
    queued: count(raw.queued),
    streaming: count(raw.streaming),
    retrying: count(raw.retrying),
    partial: raw.partial,
    requests,
    accounts,
  };
}

export type LiveSnapshot = ReturnType<typeof decodeLiveSnapshot>;
export type LiveRequest = LiveSnapshot['requests'][number];

export async function fetchLiveRequests(generation: number, signal: AbortSignal) {
  const current = () => !signal.aborted && ltsExtensionClient.isCurrentConnection(generation);
  if (!current()) return null;
  const client = ltsExtensionClient.captureConnection();
  try {
    const raw = await client.get<unknown>('/live-requests', { params: { limit }, signal });
    return current() ? decodeLiveSnapshot(raw) : null;
  } catch (error) {
    if (current()) throw error;
    return null;
  }
}
