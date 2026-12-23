/**
 * OAuth 与设备码登录相关 API
 */

import { apiClient } from './client';
import { readPluginAccountRoute } from './plugins';

export type OAuthProvider =
  | 'codex'
  | 'anthropic'
  | 'antigravity'
  | 'gemini-cli'
  | 'google-ultra'
  | 'kimi'
  | 'kimi-ai'
  | 'xai'
  | 'copilot'
  | 'devin'
  | 'meta';

export interface OAuthStartResponse {
  url: string;
  state?: string;
  user_code?: string;
  expires_in?: number;
}

export interface OAuthCallbackResponse {
  status: 'ok';
}

export interface CopilotLoginInfo {
  provider?: string;
  verification_uri?: string;
  user_code?: string;
  expires_at?: string;
  interval_seconds?: number;
}

const WEBUI_SUPPORTED: OAuthProvider[] = [
  'codex',
  'anthropic',
  'antigravity',
  'gemini-cli',
  'google-ultra',
  'xai',
  'devin',
];
const V8_AUTH_PROVIDER_MAP: Partial<Record<OAuthProvider, string>> = {
  anthropic: 'claude',
};

export interface SiwcBindResponse {
  status: 'ok'; url: string; state: string; flow: 'siwc_bind'; expires_in: number;
}
export function captureSiwcBindingApi() {
  const client = apiClient.captureConnection();
  return {
    start: (name: string) => client.post<SiwcBindResponse>('/oauth/siwc/bind', { name }),
    cancel: (state: string) => client.delete('/oauth/session', { params: { state } }),
    status: (state: string, signal?: AbortSignal) => client.get<{status:'ok'|'wait'|'error';error?:string}>('/oauth/status', {params:{state},signal}),
    callback: (redirect_url: string, signal?: AbortSignal) => client.post('/oauth/callback', {provider:'codex',redirect_url}, {signal}),
  };
}

// 账号重登由 Core 按文件身份选择 provider，避免插件多入口时新建账号。
export function captureCredentialRecovery(name: string, authIndex?: string) {
  if (!name.trim()) throw new TypeError('Missing credential name');
  const client = apiClient.captureConnection();
  return {
    start: () => client.post<OAuthStartResponse>('/oauth/auth-url', {
      name, ...(authIndex ? { auth_index: authIndex } : {}), is_webui: true,
    }),
    status: (state: string, signal: AbortSignal) =>
      client.get<{status: 'wait' | 'error' | 'ok'; saved?: boolean; adopted?: boolean; adoption_error?: string; error?: string}>(
        '/oauth/status', {params: {state}, signal}
      ),
    callback: (redirectUrl: string, signal: AbortSignal) =>
      client.post('/oauth/callback', {redirect_url: redirectUrl}, {signal}),
    cancel: (state: string) => client.delete('/oauth/session', {params: {state}}),
  };
}

export interface OAuthStartOptions {
  projectId?: string;
  signal?: AbortSignal;
  client?: ReturnType<typeof apiClient.captureConnection>;
  /**
   * Login proxy. Core only accepts `proxy_url` in a POST body (a
   * query-string proxy_url is rejected), so a non-empty value switches the
   * request to POST with provider/is_webui in the body; blank keeps the
   * original GET form. Port of upstream 6b1b94a7 with the per-credential
   * persistence confirmed against Core 27f3abfb: the proxy is used for this
   * login and, once it succeeds, saved to the new credential for later
   * requests; only the page-side input is memory-only.
   */
  proxyUrl?: string;
}

export const oauthApi = {
  startAuth: (provider: OAuthProvider, options?: OAuthStartOptions) => {
    const params: Record<string, string | boolean> = {};
    if (WEBUI_SUPPORTED.includes(provider)) {
      params.is_webui = true;
    }
    if (provider === 'gemini-cli' && options?.projectId) {
      params.project_id = options.projectId;
    }
    // v8 dispatches by provider query; Core names the Anthropic flow `claude`.
    params.provider = V8_AUTH_PROVIDER_MAP[provider] ?? provider;
    const proxyUrl = options?.proxyUrl?.trim();
    if (proxyUrl) {
      // Core rejects proxy_url in the query string; provider/is_webui move
      // into the body. project_id stays a query parameter (Core reads the
      // project id only from the query string).
      const queryParams: Record<string, string | boolean> = {};
      if (provider === 'gemini-cli' && options?.projectId) {
        queryParams.project_id = options.projectId;
      }
      return (options?.client ?? apiClient).post<OAuthStartResponse>(
        '/oauth/auth-url',
        {
          provider: params.provider,
          is_webui: params.is_webui,
          proxy_url: proxyUrl,
        },
        {
          params: queryParams,
          signal: options?.signal,
        }
      );
    }
    return (options?.client ?? apiClient).get<OAuthStartResponse>('/oauth/auth-url', {
      params,
      signal: options?.signal,
    });
  },

  getAuthStatus: (state: string, signal?: AbortSignal) =>
    apiClient.get<{ status: 'ok' | 'wait' | 'error'; error?: string }>('/oauth/status', {
      params: { state },
      signal,
    }),

  // Copilot 设备码登录的 user_code 展示通道：Core 插件 management 路由，
  // state 是 copilot-auth-url 返回的登录流 ID；device_code 不外发。
  copilotLoginInfo: (state: string, signal?: AbortSignal) =>
    readPluginAccountRoute<CopilotLoginInfo>('copilot', { state }, signal),

  submitCallback: (provider: OAuthProvider, redirectUrl: string, signal?: AbortSignal) =>
    apiClient.post<OAuthCallbackResponse>(
      '/oauth/callback',
      {
        provider,
        redirect_url: redirectUrl,
      },
      { signal }
    ),
};
