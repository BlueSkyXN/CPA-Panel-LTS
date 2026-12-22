/**
 * Formatting functions for quota display.
 */

import type { TFunction } from 'i18next';
import type { CodexUsageWindow } from '@/types';
import { normalizeNumberValue } from './parsers';

export function formatQuotaResetTime(value?: string): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

export function formatUnixSeconds(value: number | null): string {
  if (!value) return '-';
  const date = new Date(value * 1000);
  if (Number.isNaN(date.getTime())) return '-';
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });
}

export const normalizeCodexEpochMs = (value: number): number => (value > 1e12 ? value : value * 1000);
const MAX_DATE_MS = 8_640_000_000_000_000;

// undefined 表示未提供重置时间，null 表示字段无效。相对时间从收到额度响应时起算。
export function codexWindowResetMs(window: CodexUsageWindow, snapshotAt: number): number | null | undefined {
  const absolute = window.reset_at ?? window.resetAt;
  if (absolute != null) {
    const reset = normalizeNumberValue(absolute);
    if (reset === null || !Number.isSafeInteger(reset) || reset < 0 || reset > MAX_DATE_MS) return null;
    if (reset > 0) return normalizeCodexEpochMs(reset);
  }
  const relative = window.reset_after_seconds ?? window.resetAfterSeconds;
  if (relative == null) return undefined;
  const seconds = normalizeNumberValue(relative);
  if (seconds === null || seconds < 0) return null;
  const ms = snapshotAt + Math.round(seconds * 1000);
  return Number.isSafeInteger(ms) && ms <= MAX_DATE_MS ? ms : null;
}

export function formatCodexResetLabel(window?: CodexUsageWindow | null, snapshotAt = Date.now()): string {
  const ms = window && codexWindowResetMs(window, snapshotAt);
  return ms == null ? '-' : formatUnixSeconds(ms / 1000);
}

export function createStatusError(message: string, status?: number): Error & { status?: number } {
  const error = new Error(message) as Error & { status?: number };
  if (status !== undefined) {
    error.status = status;
  }
  return error;
}

export function getStatusFromError(err: unknown): number | undefined {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const rawStatus = (err as { status?: unknown }).status;
    if (typeof rawStatus === 'number' && Number.isFinite(rawStatus)) {
      return rawStatus;
    }
    const asNumber = Number(rawStatus);
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return asNumber;
    }
  }
  return undefined;
}

export function formatKimiResetHint(t: TFunction, hint?: string): string {
  if (!hint) return '';
  return t('kimi_quota.reset_hint', { hint });
}
