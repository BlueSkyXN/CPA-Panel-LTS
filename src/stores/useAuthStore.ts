/**
 * 认证状态管理
 * 从原项目 src/modules/login.js 和 src/core/connection.js 迁移
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { AuthState, LoginCredentials, ConnectionStatus, ServerRuntimeKind } from '@/types';
import { STORAGE_KEY_AUTH } from '@/utils/constants';
import {
  readProfiles,
  saveProfile,
  tabAuthStorage,
  writeResidentLock,
} from '@/services/storage/connectionProfiles';
import { apiClient } from '@/services/api/client';
import { configFileApi } from '@/services/api/configFile';
import { versionApi } from '@/services/api/version';
import { pluginsApi } from '@/services/api/plugins';
import { flowControlApi } from '@/services/api/flowControl';
import { parseFlowCapabilities } from '@/lts/flowControl/model';
import { useConfigStore } from './useConfigStore';
import { useNotificationStore } from './useNotificationStore';
import { useUsageStatsStore } from './useUsageStatsStore';
import { useModelsStore } from './useModelsStore';
import { useQuotaStore } from './useQuotaStore';
import { usePluginMutationStore } from './usePluginMutationStore';
import { detectApiBaseFromLocation, normalizeApiBase } from '@/utils/connection';
import { LegacyBackendError, probeLegacyBackend } from '@/services/api/legacyBackendProbe';
import { generateId } from '@/utils/helpers';
import {
  getManagedConnection,
  sessionWasLoggedIn,
  setSessionLoggedIn,
} from '@/services/connectionRuntime';

type PluginSupportState = Pick<
  AuthState,
  'supportsPlugin' | 'pluginSupportKnown' | 'pluginSupportSource'
>;

type FlowSupportState = Pick<AuthState, 'supportsFlowControl' | 'flowSupportKnown'>;

interface AuthStoreState extends AuthState {
  profileId: string;
  connectionStatus: ConnectionStatus;
  connectionError: string | null;

  // 操作
  login: (credentials: LoginCredentials) => Promise<boolean>;
  logout: (reason?: 'unauthorized') => void;
  checkAuth: () => Promise<boolean>;
  restoreSession: () => Promise<boolean>;
  updateServerVersion: (
    version: string | null,
    buildDate?: string | null,
    runtimeKind?: ServerRuntimeKind | null
  ) => void;
  updateServerRuntimeKind: (runtimeKind: ServerRuntimeKind) => void;
  updateServerPluginSupport: (supportsPlugin: boolean) => void;
  updateServerReasoningEffortPolicy: (supported: boolean) => void;
  updateConnectionStatus: (status: ConnectionStatus, error?: string | null) => void;
}

let restoreSessionPromise: Promise<boolean> | null = null;

const probePluginSupport = async (): Promise<boolean> => {
  try {
    await pluginsApi.list();
    return true;
  } catch {
    return false;
  }
};

// Flow capability comes from the status payload itself, not a response header:
// supported + schema 3 mirrors the sidecar's own editable condition. A missing
// endpoint (404/501) or an unreadable payload means the surface stays hidden.
const probeFlowControlSupport = async (): Promise<boolean> => {
  try {
    const data = parseFlowCapabilities(await flowControlApi.getStatus());
    return data?.supported === true && data['schema-version'] >= 3;
  } catch {
    return false;
  }
};

const resolveFlowSupport = async (
  connectionGeneration: number
): Promise<FlowSupportState | null> => {
  const probeSupported = await probeFlowControlSupport();
  if (!apiClient.isCurrentConnection(connectionGeneration)) {
    return null;
  }
  return {
    supportsFlowControl: probeSupported,
    flowSupportKnown: true,
  };
};

const resolvePluginSupport = async (
  connectionGeneration: number,
  getPluginSupportState: () => PluginSupportState
): Promise<PluginSupportState | null> => {
  if (!apiClient.isCurrentConnection(connectionGeneration)) {
    return null;
  }

  let pluginSupport = getPluginSupportState();
  if (!pluginSupport.pluginSupportKnown) {
    const probeSupported = await probePluginSupport();
    if (!apiClient.isCurrentConnection(connectionGeneration)) {
      return null;
    }
    pluginSupport = getPluginSupportState();
    if (!pluginSupport.pluginSupportKnown) {
      return {
        supportsPlugin: probeSupported,
        pluginSupportKnown: true,
        pluginSupportSource: 'probe',
      };
    }
  }

  return pluginSupport;
};

const detectRuntimeKind = async (currentRuntimeKind: ServerRuntimeKind): Promise<ServerRuntimeKind> => {
  if (currentRuntimeKind !== 'unknown') {
    return currentRuntimeKind;
  }

  try {
    return await versionApi.detectRuntimeKind();
  } catch (error) {
    console.warn('Runtime kind detection failed:', error);
    return 'unknown';
  }
};

export const useAuthStore = create<AuthStoreState>()(
  persist(
    (set, get) => ({
      // 初始状态
      isAuthenticated: false,
      profileId: '',
      apiBase: '',
      managementKey: '',
      rememberPassword: false,
      serverVersion: null,
      serverBuildDate: null,
      serverRuntimeKind: 'unknown',
      supportsPlugin: false,
      supportsReasoningEffortPolicy: false,
      supportsAutoModel: false,
      pluginSupportKnown: false,
      pluginSupportSource: 'unknown',
      supportsFlowControl: false,
      flowSupportKnown: false,
      connectionStatus: 'disconnected',
      connectionError: null,

      // 恢复会话并自动登录
      restoreSession: () => {
        if (restoreSessionPromise) return restoreSessionPromise;

        restoreSessionPromise = (async () => {
          const wasLoggedIn = sessionWasLoggedIn();
          const { apiBase, managementKey, rememberPassword } = get();
          const resolvedBase = normalizeApiBase(apiBase || detectApiBaseFromLocation());
          const resolvedKey = managementKey || '';
          const resolvedRememberPassword = rememberPassword;

          set({
            apiBase: resolvedBase,
            managementKey: resolvedKey,
            rememberPassword: resolvedRememberPassword,
          });
          apiClient.setConfig({ apiBase: resolvedBase, managementKey: resolvedKey });

          if (wasLoggedIn && resolvedBase && resolvedKey) {
            try {
              return await get().login({
                apiBase: resolvedBase,
                managementKey: resolvedKey,
                rememberPassword: resolvedRememberPassword,
              });
            } catch (error) {
              console.warn('Auto login failed:', error);
              return false;
            }
          }

          return false;
        })();

        return restoreSessionPromise;
      },

      // 登录
      login: async (credentials) => {
        const apiBase = normalizeApiBase(credentials.apiBase);
        const managementKey = credentials.managementKey.trim();
        const rememberPassword = credentials.rememberPassword ?? get().rememberPassword ?? false;
        const connectionGeneration = apiClient.setConfig({
          apiBase,
          managementKey,
        });

        try {
          set({
            connectionStatus: 'connecting',
            serverVersion: null,
            serverBuildDate: null,
            serverRuntimeKind: 'unknown',
            supportsPlugin: false,
            supportsReasoningEffortPolicy: false,
            supportsAutoModel: false,
            pluginSupportKnown: false,
            pluginSupportSource: 'unknown',
            supportsFlowControl: false,
            flowSupportKnown: false,
          });
          useConfigStore.getState().clearCache();
          useModelsStore.getState().clearCache();
          useQuotaStore.getState().clearQuotaCache();
          usePluginMutationStore.getState().clearLocks();

          // Opaque plugin YAML must not make a valid management session look unauthenticated.
          try {
            await configFileApi.fetchConfigYaml();
          } catch (error) {
            if (
              (error as { status?: number })?.status === 404 &&
              apiClient.isCurrentConnection(connectionGeneration) &&
              (await probeLegacyBackend(apiBase, managementKey)) &&
              apiClient.isCurrentConnection(connectionGeneration)
            ) {
              throw new LegacyBackendError();
            }
            throw error;
          }
          if (!apiClient.isCurrentConnection(connectionGeneration)) {
            return false;
          }
          await useConfigStore
            .getState()
            .fetchConfig(undefined, true)
            .catch((error) => {
              if ((error as { status?: number })?.status === 401) throw error;
            });
          if (!apiClient.isCurrentConnection(connectionGeneration)) return false;
          const runtimeKind = await detectRuntimeKind(get().serverRuntimeKind);
          if (!apiClient.isCurrentConnection(connectionGeneration)) {
            return false;
          }
          // Plugin and Flow probes are independent read-only calls; run them in
          // parallel so the extra capability check adds no serial login latency.
          const [pluginSupport, flowSupport] = await Promise.all([
            resolvePluginSupport(connectionGeneration, () => {
              const { supportsPlugin, pluginSupportKnown, pluginSupportSource } = get();
              return { supportsPlugin, pluginSupportKnown, pluginSupportSource };
            }),
            resolveFlowSupport(connectionGeneration),
          ]);
          if (
            !pluginSupport ||
            !flowSupport ||
            !apiClient.isCurrentConnection(connectionGeneration)
          ) {
            return false;
          }

          // 登录成功
          const existing = readProfiles().find((profile) => profile.id === get().profileId && profile.apiBase === apiBase);
          const profileId = existing?.id || generateId();
          saveProfile({
            id: profileId, name: existing?.name || apiBase, apiBase,
            environment: existing?.environment || '', rememberPassword,
            ...(rememberPassword ? { managementKey } : {}), lastUsedAt: Date.now(),
          });
          set({
            profileId,
            isAuthenticated: true,
            apiBase,
            managementKey,
            rememberPassword,
            connectionStatus: 'connected',
            connectionError: null,
            ...pluginSupport,
            ...flowSupport,
            ...(runtimeKind !== 'unknown' ? { serverRuntimeKind: runtimeKind } : {}),
          });
          setSessionLoggedIn(rememberPassword);
          return true;
        } catch (error: unknown) {
          if (!apiClient.isCurrentConnection(connectionGeneration)) {
            return false;
          }
          const message =
            error instanceof Error
              ? error.message
              : typeof error === 'string'
                ? error
                : 'Connection failed';
          set({
            connectionStatus: 'error',
            connectionError: message || 'Connection failed',
          });
          throw error;
        }
      },

      // 登出
      logout: (reason) => {
        const managed = getManagedConnection();
        // 退出锁只记录"用户明确离开"：显式退出后本机新标签页不再按常驻连接
        // 自动进入，直到再次登录/连接。401 引发的登出不上锁——密钥被拒不是
        // 用户意图，保留自动进入可自愈瞬时拒答；代价仅是密钥确实失效时每个
        // 新标签页多一次注定失败的认证请求。
        if (managed && reason !== 'unauthorized') {
          writeResidentLock(true);
          useNotificationStore.getState().clearSession();
          usePluginMutationStore.getState().clearLocks();
          managed.host.disconnect(managed.id, window);
          return;
        }
        const wasAuthenticated = get().isAuthenticated;
        restoreSessionPromise = null;
        useNotificationStore.getState().clearSession();
        apiClient.clearConfig();
        usePluginMutationStore.getState().clearLocks();
        useConfigStore.getState().clearCache();
        useUsageStatsStore.getState().clearUsageStats();
        useModelsStore.getState().clearCache();
        useQuotaStore.getState().clearQuotaCache();
        set({
          isAuthenticated: false,
          apiBase: '',
          managementKey: '',
          serverVersion: null,
          serverBuildDate: null,
          serverRuntimeKind: 'unknown',
          supportsPlugin: false,
          supportsReasoningEffortPolicy: false,
          supportsAutoModel: false,
          pluginSupportKnown: false,
          pluginSupportSource: 'unknown',
          supportsFlowControl: false,
          flowSupportKnown: false,
          connectionStatus: reason === 'unauthorized' ? 'error' : 'disconnected',
          connectionError: null,
        });
        setSessionLoggedIn(false);
        // 同上：仅显式退出上锁，401 保持自动进入以自愈瞬时拒答。
        if (reason !== 'unauthorized') writeResidentLock(true);
        if (wasAuthenticated && !managed) window.location.reload();
      },

      // 检查认证状态
      checkAuth: async () => {
        const { managementKey, apiBase } = get();

        if (!managementKey || !apiBase) {
          return false;
        }

        const connectionGeneration = apiClient.setConfig({ apiBase, managementKey });
        try {
          set({
            supportsPlugin: false,
            supportsReasoningEffortPolicy: false,
            supportsAutoModel: false,
            pluginSupportKnown: false,
            pluginSupportSource: 'unknown',
            supportsFlowControl: false,
            flowSupportKnown: false,
          });

          await configFileApi.fetchConfigYaml();
          if (!apiClient.isCurrentConnection(connectionGeneration)) {
            return false;
          }
          await useConfigStore
            .getState()
            .fetchConfig(undefined, true)
            .catch((error) => {
              if ((error as { status?: number })?.status === 401) throw error;
            });
          if (!apiClient.isCurrentConnection(connectionGeneration)) return false;
          const runtimeKind = await detectRuntimeKind(get().serverRuntimeKind);
          if (!apiClient.isCurrentConnection(connectionGeneration)) {
            return false;
          }
          // Plugin and Flow probes are independent read-only calls; run them in
          // parallel so the extra capability check adds no serial login latency.
          const [pluginSupport, flowSupport] = await Promise.all([
            resolvePluginSupport(connectionGeneration, () => {
              const { supportsPlugin, pluginSupportKnown, pluginSupportSource } = get();
              return { supportsPlugin, pluginSupportKnown, pluginSupportSource };
            }),
            resolveFlowSupport(connectionGeneration),
          ]);
          if (
            !pluginSupport ||
            !flowSupport ||
            !apiClient.isCurrentConnection(connectionGeneration)
          ) {
            return false;
          }

          set({
            isAuthenticated: true,
            connectionStatus: 'connected',
            ...pluginSupport,
            ...flowSupport,
            ...(runtimeKind !== 'unknown' ? { serverRuntimeKind: runtimeKind } : {}),
          });

          return true;
        } catch {
          if (!apiClient.isCurrentConnection(connectionGeneration)) {
            return false;
          }
          set({
            isAuthenticated: false,
            connectionStatus: 'error',
            supportsPlugin: false,
            supportsReasoningEffortPolicy: false,
            supportsAutoModel: false,
            pluginSupportKnown: false,
            pluginSupportSource: 'unknown',
            supportsFlowControl: false,
            flowSupportKnown: false,
          });
          return false;
        }
      },

      // 更新服务器版本
      updateServerVersion: (version, buildDate, runtimeKind) => {
        set((state) => ({
          serverVersion: version || null,
          serverBuildDate: buildDate || null,
          serverRuntimeKind: runtimeKind || state.serverRuntimeKind,
        }));
      },

      updateServerRuntimeKind: (runtimeKind) => {
        set({ serverRuntimeKind: runtimeKind });
      },

      updateServerPluginSupport: (supportsPlugin) => {
        set({ supportsPlugin, pluginSupportKnown: true, pluginSupportSource: 'header' });
      },
      updateServerReasoningEffortPolicy: (supported) => {
        set({ supportsReasoningEffortPolicy: supported });
      },

      // 更新连接状态
      updateConnectionStatus: (status, error = null) => {
        set({
          connectionStatus: status,
          connectionError: error,
        });
      },
    }),
    {
      name: STORAGE_KEY_AUTH,
      storage: createJSONStorage(() => tabAuthStorage),
      partialize: (state) => ({
        profileId: state.profileId,
        apiBase: state.apiBase,
        rememberPassword: state.rememberPassword,
        serverVersion: state.serverVersion,
        serverBuildDate: state.serverBuildDate,
        serverRuntimeKind: state.serverRuntimeKind,
      }),
      version: 1,
      migrate: (persistedState) => {
        if (!persistedState || typeof persistedState !== 'object') {
          return persistedState as AuthStoreState;
        }
        const nextState = { ...(persistedState as Record<string, unknown>) };
        delete nextState.supportsPlugin;
        delete nextState.supportsReasoningEffortPolicy;
        delete nextState.supportsAutoModel;
        delete nextState.pluginSupportKnown;
        delete nextState.pluginSupportSource;
        delete nextState.supportsFlowControl;
        delete nextState.flowSupportKnown;
        return nextState as unknown as AuthStoreState;
      },
    }
  )
);

// 监听全局未授权事件
if (typeof window !== 'undefined') {
  window.addEventListener('server-auto-model-update', ((event: CustomEvent) => {
    useAuthStore.setState({ supportsAutoModel: event.detail?.supported === true });
  }) as EventListener);
  window.addEventListener('server-reasoning-effort-policy-update', ((event: CustomEvent) => {
    useAuthStore.getState().updateServerReasoningEffortPolicy(event.detail?.supported === true);
  }) as EventListener);
  window.addEventListener('unauthorized', () => {
    useAuthStore.getState().logout('unauthorized');
  });

  window.addEventListener(
    'server-version-update',
    ((e: CustomEvent) => {
      const detail = e.detail || {};
      const runtimeKind =
        detail.runtimeKind === 'cpa' || detail.runtimeKind === 'home'
          ? detail.runtimeKind
          : null;
      useAuthStore
        .getState()
        .updateServerVersion(detail.version || null, detail.buildDate || null, runtimeKind);
    }) as EventListener
  );

  window.addEventListener(
    'server-plugin-support-update',
    ((e: CustomEvent) => {
      useAuthStore.getState().updateServerPluginSupport(e.detail?.supportsPlugin === true);
    }) as EventListener
  );
}
