import type { GeminiKeyConfig, OpenAIProviderConfig, ProviderKeyConfig } from '@/types/provider';
import { parseConfigBoolean } from '@/utils/configBoolean';
import {
  buildErrorRules,
  readErrorRules,
  validateErrorRule,
  type ErrorRuleDraft,
} from './errorRules';

export interface RuntimePolicyDraft {
  accountId?: string;
  vertexSignatures?: 'inherit' | 'enabled' | 'disabled';
  streamArgs?: 'inherit' | 'enabled' | 'disabled' | 'preserve';
  cooling: 'inherit' | 'enabled' | 'disabled';
  retry: string;
  errorsMode: 'inherit' | 'override';
  errorRules: ErrorRuleDraft[];
}

type RuntimePolicy = Pick<
  ProviderKeyConfig,
  'accountId' | 'allowVertexSignatures' | 'streamFunctionCallArguments' | 'disableCooling' | 'requestRetry' | 'requestScopedErrors' | 'inheritFields'
>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readStreamArgs(value: unknown): RuntimePolicyDraft['streamArgs'] {
  if (value == null) return 'inherit';
  const enabled = parseConfigBoolean(value);
  if (enabled === undefined) return 'preserve';
  return enabled ? 'enabled' : 'disabled';
}

export function readRuntimePolicy(
  config?: ProviderKeyConfig | GeminiKeyConfig | OpenAIProviderConfig,
  supportsVertexSignatures = false,
  supportsStreamArgs = false
): RuntimePolicyDraft {
  const source = config?.source;
  // A key inherits missing/null fields from its group. OpenAI policies live on the group itself.
  const keys = source?.group.keys;
  const raw = source
    ? source.keyIndex === undefined
      ? source.group
      : Array.isArray(keys) && isRecord(keys[source.keyIndex])
        ? keys[source.keyIndex]
        : {}
    : undefined;
  const accountId = raw ? raw['account-id'] : config?.accountId;
  const vertex = raw ? raw['allow-vertex-signatures'] : config?.allowVertexSignatures;
  const streamArgs = raw ? raw['stream-function-call-arguments'] : config?.streamFunctionCallArguments;
  const cooling = raw ? raw['disable-cooling'] : config?.disableCooling;
  const retry = raw ? raw['request-retry'] : config?.requestRetry;
  const errors = raw ? raw['request-scoped-errors'] : config?.requestScopedErrors;

  return {
    ...(typeof accountId === 'string' && accountId.trim() ? { accountId: accountId.trim() } : {}),
    ...(supportsVertexSignatures ? { vertexSignatures: vertex === true ? 'enabled' as const : vertex === false ? 'disabled' as const : 'inherit' as const } : {}),
    ...(supportsStreamArgs ? { streamArgs: readStreamArgs(streamArgs) } : {}),
    cooling: typeof cooling === 'boolean' ? (cooling ? 'disabled' : 'enabled') : 'inherit',
    retry: typeof retry === 'number' ? String(retry) : '',
    errorsMode: errors == null ? 'inherit' : 'override',
    errorRules: readErrorRules(config?.requestScopedErrors),
  };
}

export function validateRuntimePolicy(
  draft: RuntimePolicyDraft,
  supportsErrors = true
): string | null {
  const retry = draft.retry.trim();
  if (retry && (!/^[+-]?\d+$/.test(retry) || !Number.isSafeInteger(Number(retry)))) {
    return 'providersPage.runtimePolicy.invalidRetry';
  }
  if (!supportsErrors || draft.errorsMode === 'inherit') return null;

  for (const rule of draft.errorRules) {
    const error = validateErrorRule(rule);
    if (error) return error;
  }
  return null;
}

/** Call validateRuntimePolicy before saving. Invalid drafts throw rather than silently lose rules. */
export function buildRuntimePolicy(
  draft: RuntimePolicyDraft,
  supportsErrors = true
): RuntimePolicy {
  const error = validateRuntimePolicy(draft, supportsErrors);
  if (error) throw new Error(error);
  const result: RuntimePolicy = {
    inheritFields: [],
    accountId: draft.accountId?.trim() || undefined,
    disableCooling: undefined,
    requestRetry: undefined,
    ...(supportsErrors ? { requestScopedErrors: undefined } : {}),
  };
  if (draft.accountId !== undefined && !result.accountId) result.inheritFields!.push('account-id');
  if (draft.vertexSignatures === 'inherit') result.inheritFields!.push('allow-vertex-signatures');
  else if (draft.vertexSignatures) result.allowVertexSignatures = draft.vertexSignatures === 'enabled';
  if (draft.streamArgs === 'inherit') result.inheritFields!.push('stream-function-call-arguments');
  else if (draft.streamArgs === 'enabled' || draft.streamArgs === 'disabled') {
    result.streamFunctionCallArguments = draft.streamArgs === 'enabled';
  }
  if (draft.cooling === 'inherit') result.inheritFields!.push('disable-cooling');
  else result.disableCooling = draft.cooling === 'disabled';
  if (!draft.retry.trim()) result.inheritFields!.push('request-retry');
  else result.requestRetry = Number(draft.retry.trim());
  if (supportsErrors) {
    if (draft.errorsMode === 'inherit') result.inheritFields!.push('request-scoped-errors');
    else result.requestScopedErrors = buildErrorRules(draft.errorRules);
  }
  return result;
}
