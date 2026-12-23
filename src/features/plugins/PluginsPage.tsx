import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { Sheet } from '@/components/ui/Sheet';
import { ToggleSwitch } from '@/components/ui/ToggleSwitch';
import {
  IconGithub,
  IconPlug,
  IconRefreshCw,
  IconSearch,
  IconSettings,
  IconSidebarStore,
  IconTrash2,
} from '@/components/ui/icons';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { useHeaderRefresh } from '@/hooks/useHeaderRefresh';
import { apiClient, pluginsApi } from '@/services/api';
import { isConfigNotJSONCompatible } from '@/services/api/config';
import { useAuthStore, useConfigStore, useNotificationStore } from '@/stores';
import {
  useInstalledPluginBusy,
  usePluginMutationStore,
  usePluginStoreBusy,
} from '@/stores/usePluginMutationStore';
import { getErrorMessage, isRecord } from '@/utils/helpers';
import type { PluginConfigField, PluginListEntry, PluginListResponse } from '@/types';
import {
  buildPluginConfigDraft,
  buildPluginConfigPatch,
  normalizePluginConfigFieldType,
  type PluginConfigDraft,
} from './pluginConfigDraft';
import {
  getPluginTitle,
  notifyPluginResourcesChanged,
  resolvePluginAssetURL,
} from './pluginResources';
import { waitForPluginState } from './pluginPolling';
import { PluginReadinessSheet } from './PluginReadinessSheet';
import styles from './PluginsPage.module.scss';

type EditingDraft = PluginConfigDraft & {
  initial: PluginConfigDraft;
  connectionKey: string;
};

type PluginRuntimeWaitStatus = 'ready' | 'globalDisabled' | 'timeout';

function PluginCardLogo({ src }: { src: string }) {
  const [failed, setFailed] = useState(false);
  const showImage = Boolean(src) && !failed;

  return showImage ? (
    <img src={src} alt="" onError={() => setFailed(true)} />
  ) : (
    <IconPlug size={18} />
  );
}

const hasStatus = (error: unknown, status: number) => isRecord(error) && error.status === status;

const hasRestartRequired = (value: unknown) => isRecord(value) && value.restart_required === true;

const hasRestartRequiredError = (error: unknown) =>
  isRecord(error) && (hasRestartRequired(error.details) || hasRestartRequired(error.data));

export function PluginsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const apiBase = useAuthStore((state) => state.apiBase);
  const profileId = useAuthStore((state) => state.profileId);
  const managementKey = useAuthStore((state) => state.managementKey);
  const connectionGeneration = apiClient.getConnectionGeneration();
  const connectionKey = `${connectionGeneration}:${profileId}:${apiBase}`;
  const [readinessPlugin, setReadinessPlugin] = useState<{
    plugin: PluginListEntry;
    connectionKey: string;
  } | null>(null);
  const clearConfigCache = useConfigStore((state) => state.clearCache);
  const showNotification = useNotificationStore((state) => state.showNotification);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);

  const [data, setData] = useState<PluginListResponse | null>(null);
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [editingPlugin, setEditingPlugin] = useState<PluginListEntry | null>(null);
  const [editingDraft, setDraft] = useState<EditingDraft | null>(null);
  const draft = editingDraft?.connectionKey === connectionKey ? editingDraft : null;
  const dirty = !!draft && (
    draft.enabled !== draft.initial.enabled ||
    draft.priority !== draft.initial.priority ||
    Object.keys(draft.values).some((key) => draft.values[key] !== draft.initial.values[key])
  );
  const confirmationOpen = useNotificationStore((state) => state.confirmation.isOpen);
  const discardDialog = {
    title: t('common.unsaved_changes_title'),
    message: t('common.discard_changes_message'),
    confirmText: t('common.discard_changes'),
    cancelText: t('common.stay'),
    variant: 'danger' as const,
  };
  const isCurrentLayer = usePageTransitionLayer()?.isCurrentLayer ?? true;
  useUnsavedChangesGuard({ enabled: isCurrentLayer, shouldBlock: dirty, dialog: discardDialog });
  const [mutatingID, setMutatingID] = useState('');
  const [deletingID, setDeletingID] = useState('');
  const [openingConfigID, setOpeningConfigID] = useState('');
  const configRequestSeq = useRef(0);
  const formRef = useRef<HTMLDivElement>(null);
  const listRequestSeq = useRef(0);
  const storeBusy = usePluginStoreBusy();
  const installedBusy = useInstalledPluginBusy();
  const syncPluginMutationConnection = usePluginMutationStore((state) => state.syncConnection);
  const tryBeginInstalledMutation = usePluginMutationStore(
    (state) => state.tryBeginInstalledMutation
  );
  const endInstalledMutation = usePluginMutationStore((state) => state.endInstalledMutation);
  // 锁跟着连接走：401 重登或切连接后旧登记的锁全部作废，旧连接的迟到结果也不能再锁新连接。
  useEffect(() => {
    syncPluginMutationConnection(connectionKey);
    configRequestSeq.current += 1;
    setMutatingID('');
    setDeletingID('');
    setOpeningConfigID('');
  }, [connectionKey, managementKey, connectionStatus, syncPluginMutationConnection]);
  // 锁由变更自身持有（begin/end 成对），因此本组件卸载不会误释放、remount 也不会提前解锁。
  // 取得锁与检查是同步一步：同一任务内第二次触发拿不到锁，调用方必须直接返回，
  // 既不设 busy 状态、也不发请求（否则第二个调用方的 finally 会清掉第一个的状态）。
  const acquireInstalledMutation = useCallback(
    () => tryBeginInstalledMutation(),
    [tryBeginInstalledMutation]
  );

  const connected = connectionStatus === 'connected';

  useEffect(() => {
    setEditingPlugin(null);
    setDraft(null);
    setData(null);
    return () => {
      configRequestSeq.current += 1;
      listRequestSeq.current += 1;
    };
  }, [connectionKey]);

  const loadPlugins = useCallback(async () => {
    const request = ++listRequestSeq.current;
    const isCurrent = () =>
      request === listRequestSeq.current && apiClient.isCurrentConnection(connectionGeneration);
    if (!connected) {
      setLoading(false);
      setError(t('notification.connection_required'));
      return;
    }

    setLoading(true);
    setError('');
    try {
      const plugins = await pluginsApi.list();
      if (isCurrent()) setData(plugins);
    } catch (err: unknown) {
      if (!isCurrent()) return;
      setError(
        hasStatus(err, 404)
          ? t('plugin_management.unsupported_backend')
          : getErrorMessage(err, t('plugin_management.load_failed'))
      );
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [connected, connectionGeneration, t]);

  const waitForPluginRuntimeState = useCallback(
    async (
      id: string,
      enabled: boolean,
      expectedGeneration = apiClient.getConnectionGeneration()
    ): Promise<PluginRuntimeWaitStatus | 'stale'> => {
      const result = await waitForPluginState(
        id,
        (item, response) =>
          enabled
            ? !response.pluginsEnabled || (item.registered && item.effectiveEnabled)
            : !item.effectiveEnabled,
        undefined,
        undefined,
        expectedGeneration
      );
      if (result.stale || !apiClient.isCurrentConnection(expectedGeneration)) {
        return 'stale';
      }
      listRequestSeq.current += 1;
      setLoading(false);
      setData(result.response);
      if (enabled && !result.response.pluginsEnabled) {
        return 'globalDisabled';
      }
      return result.timedOut ? 'timeout' : 'ready';
    },
    []
  );

  useHeaderRefresh(loadPlugins, connected);

  useEffect(() => {
    void loadPlugins();
  }, [loadPlugins]);

  const pluginStats = useMemo(() => {
    const plugins = data?.plugins ?? [];
    return {
      discovered: plugins.length,
      registered: plugins.filter((plugin) => plugin.registered).length,
      configured: plugins.filter((plugin) => plugin.configured).length,
      effective: plugins.filter((plugin) => plugin.effectiveEnabled).length,
    };
  }, [data?.plugins]);

  const visiblePlugins = useMemo(() => {
    const query = filter.trim().toLowerCase();
    const plugins = data?.plugins ?? [];
    if (!query) return plugins;

    return plugins.filter((plugin) => {
      const haystack = [
        plugin.id,
        plugin.path,
        plugin.metadata?.name,
        plugin.metadata?.author,
        plugin.metadata?.version,
        plugin.metadata?.githubRepository,
        ...plugin.menus.map((menu) => `${menu.menu} ${menu.path} ${menu.description}`),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [data?.plugins, filter]);

  const resolvePluginAsset = useCallback(
    (value: string) => resolvePluginAssetURL(value, apiBase),
    [apiBase]
  );

  const openConfigSheet = async (plugin: PluginListEntry) => {
    if (!connected || draft || openingConfigID || mutatingID || deletingID || storeBusy) return;
    const token = acquireInstalledMutation();
    if (!token) return;

    const requestSeq = configRequestSeq.current + 1;
    configRequestSeq.current = requestSeq;
    setOpeningConfigID(plugin.id);
    setEditingPlugin(plugin);
    setDraft(null);

    try {
      const currentConfig = await pluginsApi.getConfig(plugin.id);
      if (configRequestSeq.current !== requestSeq || !apiClient.isCurrentConnection(connectionGeneration)) return;

      const initial = buildPluginConfigDraft(plugin, currentConfig);
      setDraft({ ...initial, initial, connectionKey });
    } catch (err: unknown) {
      if (configRequestSeq.current !== requestSeq || !apiClient.isCurrentConnection(connectionGeneration)) return;

      setEditingPlugin(null);
      setDraft(null);
      if (isConfigNotJSONCompatible(err)) {
        showConfirmation({
          title: t('plugin_management.yaml_required_title'),
          message: t('plugin_management.yaml_required_message'),
          confirmText: t('plugin_management.open_yaml'),
          cancelText: t('common.cancel'),
          onConfirm: () => navigate('/config?tab=source'),
        });
        return;
      }
      showNotification(
        hasStatus(err, 404)
          ? t('plugin_management.config_not_found')
          : `${t('plugin_management.config_load_failed')}: ${getErrorMessage(
              err,
              t('plugin_management.config_load_failed')
            )}`,
        'error'
      );
    } finally {
      endInstalledMutation(token);
      if (configRequestSeq.current === requestSeq) {
        setOpeningConfigID('');
      }
    }
  };

  const closeConfigSheet = () => {
    if (mutatingID || openingConfigID || deletingID || storeBusy || installedBusy) return;
    setEditingPlugin(null);
    setDraft(null);
  };

  const confirmCloseConfig = () => {
    if (mutatingID || openingConfigID || deletingID || storeBusy || installedBusy || confirmationOpen) return false;
    if (!dirty) return true;
    showConfirmation({ ...discardDialog, onConfirm: closeConfigSheet });
    return false;
  };

  const updateDraft = (updater: (current: PluginConfigDraft) => PluginConfigDraft) => {
    if (mutatingID) return;
    setDraft((current) => (current ? { ...current, ...updater(current) } : current));
  };

  const handleTogglePlugin = async (plugin: PluginListEntry, enabled: boolean) => {
    // 与删除/配置/Store 安装共用同一互斥：任一在途都不再发起启停。
    if (!connected || mutatingID || openingConfigID || deletingID || storeBusy) return;
    const token = acquireInstalledMutation();
    if (!token) return;
    const requestGeneration = apiClient.getConnectionGeneration();
    setMutatingID(plugin.id);
    try {
      await pluginsApi.updateEnabled(plugin.id, enabled);
      if (!apiClient.isCurrentConnection(requestGeneration)) return;
      clearConfigCache();
      const status = await waitForPluginRuntimeState(plugin.id, enabled, requestGeneration);
      if (status === 'stale') return;
      if (status === 'ready') {
        notifyPluginResourcesChanged();
        showNotification(t('plugin_management.toggle_success'), 'success');
      } else {
        showNotification(
          t(
            status === 'globalDisabled'
              ? 'plugin_management.global_disabled_hint'
              : 'plugin_management.runtime_pending'
          ),
          'warning'
        );
      }
    } catch (err: unknown) {
      if (!apiClient.isCurrentConnection(requestGeneration)) return;
      showNotification(
        `${t('plugin_management.toggle_failed')}: ${getErrorMessage(
          err,
          t('plugin_management.toggle_failed')
        )}`,
        'error'
      );
    } finally {
      endInstalledMutation(token);
      if (apiClient.isCurrentConnection(requestGeneration)) {
        setMutatingID('');
      }
    }
  };

  const handleDeletePlugin = (plugin: PluginListEntry) => {
    if (!connected || mutatingID || openingConfigID || deletingID || storeBusy) return;

    const openGeneration = apiClient.getConnectionGeneration();
    const name = getPluginTitle(plugin);
    showConfirmation({
      title: t('plugin_management.delete_confirm_title'),
      message: t('plugin_management.delete_confirm_message', { name, id: plugin.id }),
      variant: 'danger',
      confirmText: t('plugin_management.delete_plugin'),
      onConfirm: async () => {
        if (!apiClient.isCurrentConnection(openGeneration)) return;
        // 确认回调可能在同一个任务里被触发多次（同步双 click）：先同步取锁，
        // 取不到就直接返回，既不发请求也不碰 busy 状态。
        const token = acquireInstalledMutation();
        if (!token) return;
        setDeletingID(plugin.id);
        setMutatingID(plugin.id);
        const requestGeneration = openGeneration;
        try {
          const result = await pluginsApi.deletePlugin(plugin.id);
          if (!apiClient.isCurrentConnection(requestGeneration)) return;
          clearConfigCache();
          if (editingPlugin?.id === plugin.id) {
            setEditingPlugin(null);
            setDraft(null);
          }
          await loadPlugins();
          if (!apiClient.isCurrentConnection(requestGeneration)) return;
          notifyPluginResourcesChanged();
          showNotification(t('plugin_management.delete_success'), 'success');
          if (result.restartRequired) {
            showNotification(t('plugin_management.delete_restart_required'), 'warning');
          }
        } catch (err: unknown) {
          if (!apiClient.isCurrentConnection(requestGeneration)) return;
          const restartRequired = hasRestartRequiredError(err);
          const fallback = restartRequired
            ? t('plugin_management.delete_restart_required')
            : t('plugin_management.delete_failed');
          showNotification(
            `${t('plugin_management.delete_failed')}: ${getErrorMessage(err, fallback)}`,
            restartRequired ? 'warning' : 'error'
          );
        } finally {
          endInstalledMutation(token);
          if (apiClient.isCurrentConnection(requestGeneration)) {
            setDeletingID('');
            setMutatingID('');
          }
        }
      },
    });
  };

  const handleSaveConfig = async () => {
    if (!connected || !apiClient.isCurrentConnection(connectionGeneration) || !editingPlugin || !draft || openingConfigID || mutatingID || deletingID || storeBusy) return;
    const { patch, errors } = buildPluginConfigPatch(draft, editingPlugin.configFields, t);

    if (Object.keys(errors).length > 0) {
      setDraft({ ...draft, errors });
      // 错误文案插入后再定位，避免固定底栏挡住输入框下方的提示。
      const form = formRef.current;
      requestAnimationFrame(() => {
        if (!form || form !== formRef.current) return;
        const field = form.querySelector<HTMLElement>('[aria-invalid="true"]');
        if (!field) return;
        field.focus({ preventScroll: true });
        (field.closest('[data-plugin-field], .form-group') ?? field).scrollIntoView({ block: 'center' });
      });
      showNotification(t('plugin_management.validation_failed'), 'warning');
      return;
    }

    const enabledChanged =
      typeof patch.enabled === 'boolean' && patch.enabled !== editingPlugin.enabled;
    const configPatch = { ...patch };
    delete configPatch.enabled;
    const hasConfigChanges = Object.keys(configPatch).length > 0;

    if (!enabledChanged && !hasConfigChanges) {
      setEditingPlugin(null);
      setDraft(null);
      showNotification(t('plugin_management.save_success'), 'success');
      return;
    }

    const token = acquireInstalledMutation();
    if (!token) return;
    setMutatingID(editingPlugin.id);
    const requestGeneration = apiClient.getConnectionGeneration();
    try {
      if (hasConfigChanges) {
        await pluginsApi.patchConfig(editingPlugin.id, configPatch);
      }
      if (!apiClient.isCurrentConnection(requestGeneration)) return;
      if (enabledChanged) {
        await pluginsApi.updateEnabled(editingPlugin.id, patch.enabled === true);
      }
      if (!apiClient.isCurrentConnection(requestGeneration)) return;
      clearConfigCache();
      const status = enabledChanged
        ? await waitForPluginRuntimeState(
            editingPlugin.id,
            patch.enabled === true,
            requestGeneration
          )
        : await loadPlugins().then((): PluginRuntimeWaitStatus => 'ready');
      if (status === 'stale' || !apiClient.isCurrentConnection(requestGeneration)) return;
      if (status === 'ready') {
        notifyPluginResourcesChanged();
      }
      setEditingPlugin(null);
      setDraft(null);
      if (status === 'ready') {
        showNotification(t('plugin_management.save_success'), 'success');
      } else {
        showNotification(
          t(
            status === 'globalDisabled'
              ? 'plugin_management.global_disabled_hint'
              : 'plugin_management.runtime_pending'
          ),
          'warning'
        );
      }
    } catch (err: unknown) {
      if (!apiClient.isCurrentConnection(requestGeneration)) return;
      showNotification(
        `${t('plugin_management.save_failed')}: ${getErrorMessage(
          err,
          t('plugin_management.save_failed')
        )}`,
        'error'
      );
    } finally {
      endInstalledMutation(token);
      if (apiClient.isCurrentConnection(requestGeneration)) {
        setMutatingID('');
      }
    }
  };

  const handleFieldTextChange =
    (fieldName: string) => (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const value = event.target.value;
      updateDraft((current) => ({
        ...current,
        values: { ...current.values, [fieldName]: value },
        errors: { ...current.errors, [fieldName]: '' },
        touchedFields: { ...current.touchedFields, [fieldName]: true },
      }));
    };

  const handleFieldBooleanChange = (fieldName: string, value: boolean | '') => {
    updateDraft((current) => ({
      ...current,
      values: { ...current.values, [fieldName]: value },
      errors: { ...current.errors, [fieldName]: '' },
      touchedFields: { ...current.touchedFields, [fieldName]: true },
    }));
  };

  const handlePriorityChange = (event: ChangeEvent<HTMLInputElement>) => {
    const value = event.target.value;
    updateDraft((current) => ({
      ...current,
      priority: value,
      errors: { ...current.errors, priority: '' },
      priorityTouched: true,
    }));
  };

  const renderFieldEditor = (field: PluginConfigField) => {
    if (!draft) return null;
    const fieldType = normalizePluginConfigFieldType(field);
    const value = draft.values[field.name];
    const textValue = typeof value === 'string' ? value : '';
    const errorText = draft.errors[field.name];
    const id = `plugin-field-${field.name}`;
    const describedBy = [field.description && `${id}-hint`, errorText && `${id}-error`]
      .filter(Boolean)
      .join(' ') || undefined;

    if (fieldType === 'boolean') {
      return (
        <div key={field.name} className={styles.fieldRow} data-plugin-field>
          <div className={styles.fieldText}>
            <div className={styles.fieldLabel}>{field.name}</div>
            {field.description ? (
              <div className={styles.fieldDescription} id={`${id}-hint`}>{field.description}</div>
            ) : null}
          </div>
          <Select
            value={typeof value === 'boolean' ? String(value) : ''}
            options={[
              { value: '', label: t('plugin_management.inherit_config') },
              { value: 'true', label: 'true' },
              { value: 'false', label: 'false' },
            ]}
            onChange={(nextValue) =>
              handleFieldBooleanChange(field.name, nextValue === '' ? '' : nextValue === 'true')
            }
            ariaLabel={field.name}
            ariaInvalid={Boolean(errorText)}
            ariaDescribedBy={describedBy}
          />
          {errorText && <div role="alert" id={`${id}-error`} className={styles.fieldError}>{errorText}</div>}
        </div>
      );
    }

    if (fieldType === 'enum' && field.enumValues.length > 0) {
      return (
        <div key={field.name} className={styles.formField} data-plugin-field>
          <label htmlFor={id}>{field.name}</label>
          <Select
            id={id}
            value={textValue}
            options={[
              { value: '', label: t('plugin_management.inherit_config') },
              ...field.enumValues.map((item) => ({ value: item, label: item })),
            ]}
            onChange={(nextValue) =>
              updateDraft((current) => ({
                ...current,
                values: { ...current.values, [field.name]: nextValue },
                errors: { ...current.errors, [field.name]: '' },
                touchedFields: { ...current.touchedFields, [field.name]: true },
              }))
            }
            placeholder={t('plugin_management.select_placeholder')}
            ariaInvalid={Boolean(errorText)}
            ariaDescribedBy={describedBy}
          />
          {field.description ? <div id={`${id}-hint`} className={styles.fieldHint}>{field.description}</div> : null}
          {errorText ? <div role="alert" id={`${id}-error`} className={styles.fieldError}>{errorText}</div> : null}
        </div>
      );
    }

    if (fieldType === 'array' || fieldType === 'object') {
      return (
        <div key={field.name} className={styles.formField} data-plugin-field>
          <label htmlFor={id}>{field.name}</label>
          <textarea
            id={id}
            className={styles.textarea}
            aria-invalid={Boolean(errorText)}
            aria-describedby={describedBy}
            value={textValue}
            onChange={handleFieldTextChange(field.name)}
            placeholder={fieldType === 'array' ? '[]' : '{}'}
            spellCheck={false}
          />
          {field.description ? <div id={`${id}-hint`} className={styles.fieldHint}>{field.description}</div> : null}
          {errorText ? <div role="alert" id={`${id}-error`} className={styles.fieldError}>{errorText}</div> : null}
        </div>
      );
    }

    return (
      <Input
        key={field.name}
        id={id}
        label={field.name}
        value={textValue}
        onChange={handleFieldTextChange(field.name)}
        inputMode={fieldType === 'integer' || fieldType === 'number' ? 'decimal' : undefined}
        hint={field.description || undefined}
        error={errorText || undefined}
      />
    );
  };

  const savingConfig = Boolean(editingPlugin && mutatingID === editingPlugin.id);

  return (
    <div className={styles.page}>
      {/* ── Page Header ── */}
      <div className={styles.pageHeader}>
        <h1 className={styles.title}>{t('plugin_management.title')}</h1>
        <p className={styles.description}>{t('plugin_management.description')}</p>
      </div>

      {/* ── Alerts ── */}
      {error ? <div className={styles.errorBox}>{error}</div> : null}

      {data && !data.pluginsEnabled ? (
        <div className={styles.warningBox}>{t('plugin_management.global_disabled_hint')}</div>
      ) : null}

      {/* ── Status Bar ── */}
      {data ? (
        <div className={styles.statusBar}>
          <div className={styles.statusPill}>
            <span
              className={`${styles.statusDot} ${
                data.pluginsEnabled ? styles.statusDotOn : styles.statusDotOff
              }`}
            />
            <span className={styles.statusLabel}>{t('plugin_management.global_status')}</span>
            <span className={styles.statusValue}>
              {data.pluginsEnabled
                ? t('plugin_management.global_enabled')
                : t('plugin_management.global_disabled')}
            </span>
          </div>

          <span className={styles.statusDivider} />

          <div className={styles.statusPill}>
            <span className={styles.statusLabel}>{t('plugin_management.plugins_dir')}</span>
            <span
              className={`${styles.statusValue} ${styles.statusPathValue}`}
              title={data.pluginsDir || 'plugins'}
            >
              {data.pluginsDir || 'plugins'}
            </span>
          </div>

          <span className={styles.statusDivider} />

          {data.pluginAbiVersion && data.pluginSchemaVersion ? (
            <>
              <div className={styles.statusPill}>
                <span className={styles.statusLabel}>{t('plugin_management.host_protocol')}</span>
                <span className={styles.statusValue}>
                  ABI {data.pluginAbiVersions?.join(' / ') || data.pluginAbiVersion} · Schema{' '}
                  {data.pluginSchemaVersion}
                </span>
              </div>
              <span className={styles.statusDivider} />
            </>
          ) : null}
          <div className={styles.statusPill}>
            <span className={styles.statusLabel}>{t('plugin_management.discovered')}</span>
            <span className={styles.statusValue}>{pluginStats.discovered}</span>
          </div>

          <span className={styles.statusDivider} />

          <div className={styles.statusPill}>
            <span className={styles.statusLabel}>{t('plugin_management.effective')}</span>
            <span className={styles.statusValue}>
              {pluginStats.effective}/{pluginStats.registered}
            </span>
          </div>
        </div>
      ) : null}

      {/* ── Toolbar ── */}
      <div className={styles.toolbar}>
        <Input
          type="search"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          placeholder={t('plugin_management.search_placeholder')}
          aria-label={t('plugin_management.search_label')}
          rightElement={<IconSearch size={16} />}
        />
        <Button
          variant="secondary"
          size="sm"
          onClick={loadPlugins}
          disabled={!connected || loading || Boolean(mutatingID || deletingID || storeBusy)}
          loading={loading}
        >
          <IconRefreshCw size={16} />
          {t('plugin_management.refresh')}
        </Button>
        <Button variant="secondary" size="sm" onClick={() => navigate('/plugin-store')}>
          <IconSidebarStore size={16} />
          {t('plugin_store.title')}
        </Button>
      </div>

      {/* ── Plugin List ── */}
      {loading ? (
        <div className={styles.pluginList}>
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className={styles.skeletonRow}>
              <div className={styles.skeletonAvatar} />
              <div className={styles.skeletonText}>
                <div className={styles.skeletonLine} />
                <div className={styles.skeletonLine} />
              </div>
            </div>
          ))}
        </div>
      ) : visiblePlugins.length === 0 ? (
        <EmptyState
          title={t('plugin_management.no_plugins')}
          description={t('plugin_management.no_plugins_desc')}
          action={
            <Button variant="secondary" size="sm" onClick={loadPlugins} disabled={!connected}>
              <IconRefreshCw size={16} />
              {t('plugin_management.refresh')}
            </Button>
          }
        />
      ) : (
        <div className={styles.pluginList}>
          {visiblePlugins.map((plugin) => {
            const logo = resolvePluginAsset(plugin.logo || plugin.metadata?.logo || '');
            const github = plugin.metadata?.githubRepository.trim();
            const openingConfig = openingConfigID === plugin.id;
            const deletingPlugin = deletingID === plugin.id;
            const actionBusy = Boolean(mutatingID || openingConfigID || deletingID || storeBusy || installedBusy);
            const version = plugin.metadata?.version;
            const author = plugin.metadata?.author;

            return (
              <article key={plugin.id} className={styles.pluginRow}>
                {/* Logo */}
                <div className={styles.logoBox} aria-hidden="true">
                  <PluginCardLogo src={logo} />
                </div>

                {/* Info */}
                <div className={styles.pluginInfo}>
                  <div className={styles.pluginName}>
                    <h2>{getPluginTitle(plugin)}</h2>
                    <div className={styles.badgeRow}>
                      <span
                        className={
                          plugin.fused
                            ? styles.badgeWarning
                            : plugin.effectiveEnabled
                              ? styles.badgeSuccess
                              : styles.badgeMuted
                        }
                      >
                        {plugin.fused
                          ? t('plugin_management.status_fused')
                          : plugin.effectiveEnabled
                            ? t('plugin_management.status_effective')
                            : t('plugin_management.status_inactive')}
                      </span>
                      <span className={plugin.registered ? styles.badge : styles.badgeWarning}>
                        {plugin.registered
                          ? t('plugin_management.registered')
                          : t('plugin_management.not_registered')}
                      </span>
                      <span className={plugin.configured ? styles.badge : styles.badgeMuted}>
                        {plugin.configured
                          ? t('plugin_management.configured')
                          : t('plugin_management.not_configured')}
                      </span>
                      {plugin.supportsSessionBindingAdvisor && (
                        <span className={styles.badge}>{t('plugin_management.session_advisor')}</span>
                      )}
                      {plugin.supportsSessionBindingOutcomeObserver && (
                        <span className={styles.badge}>{t('plugin_management.session_observer')}</span>
                      )}
                      {plugin.supportsSessionBindingRestorer && (
                        <span className={styles.badge}>{t('plugin_management.session_restore')}</span>
                      )}
                      {plugin.supportsOAuth ? (
                        <span className={styles.badge}>{t('plugin_management.oauth')}</span>
                      ) : plugin.supportsAuth ? (
                        <span className={styles.badge}>{t('plugin_management.manual_auth')}</span>
                      ) : null}
                    </div>
                  </div>

                  <span className={styles.pluginId}>{plugin.id}</span>

                  {version || author || plugin.path || plugin.schemaVersion ? (
                    <div className={styles.pluginMeta}>
                      {plugin.schemaVersion && (
                        <span className={styles.metaItem}>Schema {plugin.schemaVersion}</span>
                      )}
                      {version ? (
                        <span className={styles.metaItem}>
                          <strong>{version}</strong>
                        </span>
                      ) : null}
                      {author ? <span className={styles.metaItem}>{author}</span> : null}
                      {plugin.path ? (
                        <span
                          className={`${styles.metaItem} ${styles.metaPath}`}
                          title={plugin.path}
                        >
                          {plugin.path}
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {/* Actions */}
                <div className={styles.rowActions}>
                  {plugin.supportsReadiness ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!connected || !plugin.effectiveEnabled || actionBusy}
                      onClick={() => setReadinessPlugin({ plugin, connectionKey })}
                    >
                      {t('plugin_management.check_readiness')}
                    </Button>
                  ) : null}
                  {plugin.supportsAuth && !plugin.supportsOAuth ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={!connected || actionBusy}
                      onClick={() => navigate('/auth-files')}
                    >
                      {t('plugin_management.manage_accounts')}
                    </Button>
                  ) : null}
                  <ToggleSwitch
                    checked={plugin.enabled}
                    onChange={(enabled) => handleTogglePlugin(plugin, enabled)}
                    disabled={!connected || actionBusy}
                    ariaLabel={t('plugin_management.enabled')}
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => openConfigSheet(plugin)}
                    disabled={!connected || actionBusy}
                    loading={openingConfig}
                  >
                    <IconSettings size={14} />
                    {t('plugin_management.edit_config')}
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => handleDeletePlugin(plugin)}
                    disabled={!connected || actionBusy}
                    loading={deletingPlugin}
                    title={t('plugin_management.delete_plugin')}
                    aria-label={t('plugin_management.delete_plugin')}
                  >
                    <IconTrash2 size={14} />
                    {t('plugin_management.delete_plugin')}
                  </Button>
                  {github ? (
                    <a
                      className={styles.iconLink}
                      href={github}
                      target="_blank"
                      rel="noreferrer"
                      title={t('plugin_management.open_repository')}
                      aria-label={t('plugin_management.open_repository')}
                    >
                      <IconGithub size={14} />
                    </a>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {connected && readinessPlugin?.connectionKey === connectionKey ? (
        <PluginReadinessSheet
          key={`${connectionKey}:${readinessPlugin.plugin.id}`}
          plugin={readinessPlugin.plugin}
          onClose={() => setReadinessPlugin(null)}
        />
      ) : null}

      {/* ── Config Sheet ── */}
      <Sheet
        open={Boolean(editingPlugin && draft)}
        onClose={closeConfigSheet}
        confirmClose={confirmCloseConfig}
        size="lg"
        title={
          editingPlugin
            ? t('plugin_management.config_title', { name: getPluginTitle(editingPlugin) })
            : t('plugin_management.edit_config')
        }
        description={editingPlugin?.id}
        closeDisabled={savingConfig || confirmationOpen}
        footer={
          <div className={styles.sheetFooter}>
            <Button variant="secondary" onClick={() => { if (confirmCloseConfig()) closeConfigSheet(); }} disabled={savingConfig}>
              {t('common.cancel')}
            </Button>
            <Button onClick={handleSaveConfig} loading={savingConfig} disabled={!connected || !dirty}>
              {t('common.save')}
            </Button>
          </div>
        }
      >
        {draft && editingPlugin ? (
          <div className={styles.configForm} ref={formRef} inert={savingConfig}>
            <section className={styles.formSection}>
              <h3>{t('plugin_management.base_settings')}</h3>
              <div className={styles.fieldRow}>
                <div className={styles.fieldText}>
                  <div className={styles.fieldLabel}>{t('plugin_management.enabled')}</div>
                  <div className={styles.fieldDescription}>
                    {t('plugin_management.enabled_hint')}
                  </div>
                </div>
                <ToggleSwitch
                  checked={draft.enabled}
                  onChange={(enabled) =>
                    updateDraft((current) => ({
                      ...current,
                      enabled,
                      enabledTouched: true,
                    }))
                  }
                  ariaLabel={t('plugin_management.enabled')}
                />
              </div>
              <Input
                label={t('plugin_management.priority')}
                value={draft.priority}
                onChange={handlePriorityChange}
                inputMode="numeric"
                error={draft.errors.priority || undefined}
              />
            </section>

            <section className={styles.formSection}>
              <h3>{t('plugin_management.config_fields')}</h3>
              {editingPlugin.configFields.length > 0 ? (
                editingPlugin.configFields.map((field) => renderFieldEditor(field))
              ) : (
                <div className={styles.emptyConfig}>{t('plugin_management.no_config_fields')}</div>
              )}
            </section>
          </div>
        ) : null}
      </Sheet>
    </div>
  );
}
