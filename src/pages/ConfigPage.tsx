import { findConfigKey, inspectConfigSource, YAML_SECTIONS } from '@/components/config/configSourceNavigation';
import { canonicalYamlKey, parseConfigDocument, projectConfigForVisual } from '@/utils/v8VisualProjection';
import { apiClient } from '@/services/api/client';
import type { ApiError } from '@/types';
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { createPortal } from 'react-dom';
import { Navigate, useSearchParams } from 'react-router-dom';
import type { ReactCodeMirrorRef } from '@uiw/react-codemirror';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import { revealFocusedTextarea } from '@/components/common/floatingActionFocus';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { downloadBlob } from '@/utils/download';
import { IconChevronDown, IconChevronUp, IconDownload, IconSearch } from '@/components/ui/icons';
import { VisualConfigEditor } from '@/components/config/VisualConfigEditor';
import {
  CONFIG_FIELDS,
  isConfigNavigationChange,
  locateConfigField,
  type ConfigLocation,
} from '@/components/config/configNavigation';
import { DiffModal } from '@/components/config/DiffModal';
import {
  describeConfigSaveIssue,
  type ConfigSaveIssue,
  type ConfigSavePhase,
} from '@/components/config/configSaveIssue';
import {
  ConfigDraftActionBar,
  type ConfigDraftStatus,
} from '@/components/config/ConfigDraftActionBar';
import { useConfigDraftReload, useConfigSaveFailureNotifier } from '@/hooks/useConfigDraftSave';
import {
  blockingVisualParseError,
  configBaselineChanged,
  normalizeYamlForVisualDiff,
  saveReviewedConfig,
  type ConfigReviewNotice,
} from '@/components/config/configDraftYaml';
import { useActionBarHeightVar } from '@/hooks/useActionBarHeightVar';
import { useUnsavedChangesGuard } from '@/hooks/useUnsavedChangesGuard';
import { registerSessionBusyCheck } from '@/services/connectionSession';
import { getManagedConnection } from '@/services/connectionRuntime';
import { readProfiles } from '@/services/storage/connectionProfiles';
import { optionalLocalStorage } from '@/services/storage/optionalStorage';
import { useVisualConfig, VisualConfigApplyError } from '@/hooks/useVisualConfig';
import { useNotificationStore, useAuthStore, useConfigStore } from '@/stores';
import { configFileApi, type ConfigYamlSnapshot } from '@/services/api/configFile';
import { readConfigBoolean } from '@/utils/configBoolean';
import { assertConfigListsUnchanged, ConfigListConflictError } from '@/utils/configListConflict';
import styles from './ConfigPage.module.scss';

type ConfigEditorTab = 'visual' | 'source';

const LazyConfigSourceEditor = lazy(() => import('@/components/config/ConfigSourceEditor'));

function readCommercialModeFromYaml(yamlContent: string): boolean {
  try {
    const parsed: unknown = projectConfigForVisual(yamlContent).toJS();
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    return readConfigBoolean((parsed as Record<string, unknown>)['commercial-mode']);
  } catch {
    return false;
  }
}

export function ConfigPage() {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedSection = searchParams.get('section');
  const requestedSubsection = searchParams.get('subsection');
  const requestedField = searchParams.get('field');
  const pageTransitionLayer = usePageTransitionLayer();
  const isCurrentLayer = pageTransitionLayer ? pageTransitionLayer.isCurrentLayer : true;
  const showNotification = useNotificationStore((state) => state.showNotification);
  const notifyConfigFailure = useConfigSaveFailureNotifier();
  const connectionStatus = useAuthStore((state) => state.connectionStatus);
  const profileId = useAuthStore((state) => state.profileId);
  const apiBase = useAuthStore((state) => state.apiBase);
  const profile =
    getManagedConnection()?.bootstrap.profile ??
    readProfiles().find((entry) => entry.id === profileId);
  const connectionName = profile?.name || apiBase || t('connections.disconnected');

  const {
    visualValues,
    visualDirty,
    visualDirtyFields,
    visualParseError,
    visualValidationErrors,
    visualHasPayloadValidationErrors,
    loadVisualValuesFromYaml,
    applyVisualChangesToYaml,
    setVisualValues,
  } = useVisualConfig();

  const [activeTab, setActiveTab] = useState<ConfigEditorTab>(() => {
    if (searchParams.get('tab') === 'source') return 'source';
    const saved = optionalLocalStorage.getItem('config-management:tab');
    if (saved === 'visual' || saved === 'source') return saved;
    return 'visual';
  });

  const effectiveTab: ConfigEditorTab = requestedSection ? 'visual' : activeTab;

  const [supportsCompaction, setSupportsCompaction] = useState(false);
  const [supportsCodexVideo, setSupportsCodexVideo] = useState(false);
  const [rawGeneration, setRawGeneration] = useState<number | null>(null);
  const showConfirmation = useNotificationStore((state) => state.showConfirmation);
  const [content, setContent] = useState('');
  const loadedYamlRef = useRef('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => registerSessionBusyCheck(() => saving), [saving]);
  // Localize a generic read failure at render time so language changes do not refetch and drop drafts.
  const [loadError, setLoadError] = useState<Error | null>(null);
  const error = loadError ? loadError.message || t('notification.refresh_failed') : '';
  // 仅记录用户源码编辑；可视化草稿物化不改变并发合并策略。
  const [dirty, setDirty] = useState(false);
  const [diffModalOpen, setDiffModalOpen] = useState(false);
  const [serverYaml, setServerYaml] = useState('');
  const [mergedYaml, setMergedYaml] = useState('');
  const [preview, setPreview] = useState<ConfigYamlSnapshot | null>(null);
  const [reviewNotice, setReviewNotice] = useState<ConfigReviewNotice>();
  const [saveIssue, setSaveIssue] = useState<ConfigSaveIssue>();
  const navigateVisual = useRef<((location: ConfigLocation) => void) | null>(null);
  const previewServerYaml = preview?.content ?? '';
  const [previewTab, setPreviewTab] = useState<ConfigEditorTab>('visual');

  // Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<{ current: number; total: number }>({
    current: 0,
    total: 0,
  });
  const [lastSearchedQuery, setLastSearchedQuery] = useState('');
  const editorRef = useRef<ReactCodeMirrorRef | null>(null);
  const [sourceTarget, setSourceTarget] = useState('');
  const [missingPath, setMissingPath] = useState('');
  const [sourceIssue, setSourceIssue] = useState<ReturnType<typeof inspectConfigSource>['issue']>();
  useEffect(() => {
    if (effectiveTab !== 'source' || loading || error) return;
    const timer = window.setTimeout(() => setSourceIssue(inspectConfigSource(content).issue), 300);
    return () => window.clearTimeout(timer);
  }, [effectiveTab, loading, error, content]);
  const locateKey = (view: NonNullable<ReactCodeMirrorRef['view']>, path: string) => {
    const { document, issue } = inspectConfigSource(view.state.doc.toString());
    if (issue) { setSourceIssue(issue); return; }
    const match = findConfigKey(document, path);
    setMissingPath(match?.exact ? '' : path);
    if (!match) return;
    view.dispatch({selection: {anchor: match.from, head: match.to}, scrollIntoView: true});
    view.focus();
  };
  const revealIssue = useCallback((issue: NonNullable<typeof sourceIssue>) => {
    setSourceIssue(issue);
    const view = editorRef.current?.view;
    if (!view) return;
    const line = view.state.doc.line(Math.min(view.state.doc.lines, issue.line));
    view.dispatch({selection: {anchor: Math.min(line.to, line.from + issue.column - 1)}, scrollIntoView: true});
    view.focus();
  }, []);
  const actionBarRef = useRef<HTMLDivElement>(null);

  const disableControls = connectionStatus !== 'connected';
  const isDirty = dirty || visualDirty;
  const shouldRenderActionBar = isCurrentLayer;
  const blockingParseError = blockingVisualParseError(effectiveTab, dirty, visualParseError);
  const hasVisualModeError = !!blockingParseError;
  const hasVisualValidationErrors =
    effectiveTab === 'visual' &&
    (Object.values(visualValidationErrors).some(Boolean) || visualHasPayloadValidationErrors);
  const unsavedChangesDialog = useMemo(
    () => ({
      title: t('common.unsaved_changes_title'),
      message: t('common.unsaved_changes_message'),
      confirmText: t('common.confirm'),
      cancelText: t('common.cancel'),
    }),
    [t]
  );

  useUnsavedChangesGuard({
    enabled: isCurrentLayer,
    shouldBlock: ({ currentLocation, nextLocation }) =>
      isDirty && !isConfigNavigationChange(currentLocation, nextLocation),
    dialog: unsavedChangesDialog,
  });

  const downloadRawConfig = () => {
    if (rawGeneration === null || disableControls) return;
    showConfirmation({
      title: t('config_management.raw_download'),
      message: t('config_management.raw_download_warning'),
      confirmText: t('config_management.raw_download'),
      onConfirm: async () => {
        try {
          const blob = await configFileApi.downloadStoredYaml(rawGeneration);
          if (!apiClient.isCurrentConnection(rawGeneration)) return;
          downloadBlob({ filename: 'config.yaml', blob });
        } catch {
          showNotification(t('config_management.raw_download_failed'), 'error');
        }
      },
    });
  };

  const loadConfig = useCallback(async () => {
    const generation = apiClient.getConnectionGeneration();
    setSupportsCompaction(false);
    setSupportsCodexVideo(false);
    setRawGeneration(null);
    setLoading(true);
    setSaved(false);
    setLoadError(null);
    try {
      const snapshot = await configFileApi.fetchConfigYaml();
      const { content: data, supportsCompaction } = snapshot;
      setSupportsCodexVideo(snapshot.supportsCodexVideo === true);
      setRawGeneration(snapshot.supportsRawYaml ? snapshot.generation : null);
      setSupportsCompaction(!!supportsCompaction);
      setContent(data);
      loadedYamlRef.current = data;
      setDirty(false);
      setDiffModalOpen(false);
      setServerYaml(data);
      setMergedYaml(data);
      setPreview(snapshot);
      setReviewNotice(undefined);
      setSaveIssue(undefined);
      loadVisualValuesFromYaml(data);
    } catch (err: unknown) {
      // 即使服务端无法解析现存 YAML，也允许已连接用户下载原文件排查。
      const failure = err as ApiError | undefined;
      if (
        typeof failure?.status === 'number' &&
        failure.status >= 500 &&
        failure.status < 600 &&
        failure.headers?.['x-cpa-config-raw'] === '1' &&
        apiClient.isCurrentConnection(generation)
      ) {
        setRawGeneration(generation);
      }
      setLoadError(err instanceof Error ? err : new Error());
    } finally {
      setLoading(false);
    }
  }, [loadVisualValuesFromYaml]);

  useEffect(() => {
    loadConfig();
  }, [loadConfig]);

  useEffect(() => {
    if (effectiveTab !== 'visual' || !visualParseError) return;

    setActiveTab('source');
    optionalLocalStorage.setItem('config-management:tab', 'source');
    showNotification(
      t('config_management.visual_mode_unavailable_detail', { message: visualParseError }),
      'error'
    );
  }, [effectiveTab, showNotification, t, visualParseError]);

  const handleConfirmSave = async () => {
    const generation = apiClient.getConnectionGeneration();
    const retryRead = saveIssue?.kind === 'readback';
    const uncertain = saveIssue?.kind === 'unknown';
    let phase: ConfigSavePhase = retryRead ? 'readback' : 'check';
    setSaving(true);
    try {
      const snapshot = await configFileApi.fetchConfigYaml();
      const latestServerYaml = snapshot.content;
      if (!apiClient.isCurrentConnection(generation)) return;
      if (preview?.generation !== generation) {
        setSaveIssue({ kind: 'check' });
        return;
      }
      // 已确认写入时仅重读。写入结果未知时先重建差异，下一次确认才允许 PUT。
      let result: 'saved' | ConfigReviewNotice;
      if (retryRead) result = 'saved';
      else if (uncertain) result = 'baseline_changed';
      else {
        phase = 'write';
        result = await saveReviewedConfig(mergedYaml, preview, snapshot, reviewNotice);
      }
      if (!apiClient.isCurrentConnection(generation)) return;
      setSaveIssue(undefined);
      if (result === 'revision_conflict') {
        setReviewNotice(result);
        return;
      }
      if (result === 'baseline_changed') {
        phase = 'check';
        // 若列表冲突导致重新合并失败，保留草稿与重载入口。
        setReviewNotice('revision_conflict');
        assertConfigListsUnchanged(previewServerYaml, mergedYaml, latestServerYaml);
        const nextMergedYaml =
          previewTab === 'visual' && !dirty
            ? applyVisualChangesToYaml(latestServerYaml)
            : mergedYaml;
        const nextServerYaml =
          previewTab === 'visual' ? normalizeYamlForVisualDiff(latestServerYaml) : latestServerYaml;

        setPreview(snapshot);
        setReviewNotice(uncertain && !configBaselineChanged(preview, snapshot) ? undefined : result);
        setServerYaml(nextServerYaml);
        setMergedYaml(nextMergedYaml);

        if (nextServerYaml === nextMergedYaml) {
          setDirty(false);
          setDiffModalOpen(false);
          setContent(latestServerYaml);
          loadedYamlRef.current = latestServerYaml;
          loadVisualValuesFromYaml(latestServerYaml);
          showNotification(t('config_management.diff.no_changes'), 'info');
        }
        return;
      }

      phase = 'readback';
      const previousCommercialMode = readCommercialModeFromYaml(previewServerYaml);
      const nextCommercialMode = readCommercialModeFromYaml(mergedYaml);
      const commercialModeChanged = previousCommercialMode !== nextCommercialMode;

      const savedSnapshot = retryRead ? snapshot : await configFileApi.fetchConfigYaml();
      const { content: latestContent } = savedSnapshot;
      if (!apiClient.isCurrentConnection(generation)) return;
      setSaved(true);
      setDirty(false);
      setDiffModalOpen(false);
      setContent(latestContent);
      loadedYamlRef.current = latestContent;
      setServerYaml(latestContent);
      setMergedYaml(latestContent);
      setPreview(savedSnapshot);
      loadVisualValuesFromYaml(latestContent);

      // Keep the global config store in sync so sidebar / other pages reflect YAML changes immediately.
      try {
        useConfigStore.getState().clearCache();
        await useConfigStore.getState().fetchConfig(undefined, true);
        if (apiClient.isCurrentConnection(generation)) {
          showNotification(t('config_management.save_success'), 'success');
        }
      } catch {
        if (apiClient.isCurrentConnection(generation)) {
          showNotification(t('config_management.save_error.refresh'), 'warning');
        }
      }

      if (commercialModeChanged && apiClient.isCurrentConnection(generation)) {
        showNotification(t('notification.commercial_mode_restart_required'), 'warning');
      }
    } catch (err: unknown) {
      if (!apiClient.isCurrentConnection(generation)) return;
      if (err instanceof VisualConfigApplyError || err instanceof ConfigListConflictError) {
        notifyConfigFailure(err);
      } else {
        const issue = describeConfigSaveIssue(err, phase, mergedYaml, dirty ? undefined : visualDirtyFields);
        setSaveIssue(uncertain && phase === 'check' ? { ...issue, kind: 'unknown' } : issue);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async () => {
    if (blockingParseError) {
      showNotification(t('config_management.visual_mode_save_blocked'), 'error');
      return;
    }

    const generation = apiClient.getConnectionGeneration();
    setSaving(true);
    try {
      const snapshot = await configFileApi.fetchConfigYaml();
      const latestServerYaml = snapshot.content;
      if (!apiClient.isCurrentConnection(generation)) return;

      // Source mode allows saving reviewed YAML drafts even when visual projection is unavailable
      // (e.g. valid v8 YAML with unsupported visual structures or a repaired editor draft).
      // Corrupted on-disk server YAML remains rejected fail-closed by Core /v8/management/config.yaml.
      const isSourceEdit = effectiveTab === 'source' && dirty;
      if (isSourceEdit) {
        // Validate the edited source text (including multi-document streams) before preview/PUT.
        const { issue } = inspectConfigSource(content);
        if (issue) { revealIssue(issue); return; }
        let baselineValid = true;
        try {
          parseConfigDocument(loadedYamlRef.current);
        } catch {
          baselineValid = false;
        }
        if (baselineValid) {
          assertConfigListsUnchanged(loadedYamlRef.current, content, latestServerYaml);
        } else if (latestServerYaml !== loadedYamlRef.current) {
          throw new Error('Configuration changed concurrently; reload before saving.');
        }
      } else {
        const desired = dirty ? content : applyVisualChangesToYaml(loadedYamlRef.current);
        assertConfigListsUnchanged(loadedYamlRef.current, desired, latestServerYaml);
        const visualBaseYaml = dirty ? content : latestServerYaml;

        try {
          parseConfigDocument(latestServerYaml);
        } catch (parseErr: unknown) {
          showNotification(
            t('config_management.visual_mode_latest_yaml_invalid', {
              message:
                parseErr instanceof Error
                  ? parseErr.message
                  : t('config_management.visual_mode_save_blocked'),
            }),
            'error'
          );
          return;
        }

        if (visualBaseYaml !== latestServerYaml) {
          try {
            parseConfigDocument(visualBaseYaml);
          } catch (parseErr: unknown) {
            showNotification(
              t('config_management.visual_mode_latest_yaml_invalid', {
                message:
                  parseErr instanceof Error
                    ? parseErr.message
                    : t('config_management.visual_mode_save_blocked'),
              }),
              'error'
            );
            return;
          }
        }
      }

      const visualBaseYaml = dirty ? content : latestServerYaml;

      // 只有真正编辑过源码才保存完整草稿；查看生成的源码仍按字段合并最新服务端配置。
      const nextMergedYaml = isSourceEdit ? content : applyVisualChangesToYaml(visualBaseYaml);

      // In visual mode, applyVisualChangesToYaml re-serializes YAML via parseDocument → toString,
      // which may reformat comments/whitespace. Normalize the server YAML through the same pipeline
      // so the diff only shows actual value changes, not cosmetic reformatting.
      let diffOriginal = latestServerYaml;
      if (!dirty) {
        diffOriginal = normalizeYamlForVisualDiff(latestServerYaml);
      }

      if (diffOriginal === nextMergedYaml) {
        setDirty(false);
        setContent(latestServerYaml);
        loadedYamlRef.current = latestServerYaml;
        setServerYaml(latestServerYaml);
        setMergedYaml(nextMergedYaml);
        setPreview(snapshot);
        loadVisualValuesFromYaml(latestServerYaml);
        showNotification(t('config_management.diff.no_changes'), 'info');
        return;
      }

      setServerYaml(diffOriginal);
      setMergedYaml(nextMergedYaml);
      setSaveIssue(undefined);
      setReviewNotice(configBaselineChanged(preview, snapshot) ? 'baseline_changed' : undefined);
      setPreview(snapshot);
      setPreviewTab(dirty ? 'source' : 'visual');
      setDiffModalOpen(true);
    } catch (err: unknown) {
      if (!apiClient.isCurrentConnection(generation)) return;
      if (err instanceof Error && err.name === 'ApiError') {
        showNotification(t('config_management.save_error.check'), 'error');
      } else {
        notifyConfigFailure(err);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleChange = useCallback((value: string) => {
    setContent(value);
    setSourceIssue(undefined);
    setMissingPath('');
    setLastSearchedQuery('');
    setDirty(true);
  }, []);

  const handleTabChange = useCallback(
    (tab: ConfigEditorTab, path = '') => {
      if (tab === effectiveTab) return;

      if (tab === 'source') {
        // Only rewrite YAML when there are pending visual changes; otherwise preserve raw YAML + comments.
        if (visualDirty) {
          try {
            const nextContent = applyVisualChangesToYaml(dirty ? content : previewServerYaml);
            if (nextContent !== content) {
              setContent(nextContent);
            }
          } catch (error: unknown) {
            notifyConfigFailure(error);
            return;
          }
        }
        setSourceTarget(path);
        setMissingPath('');
        setSourceIssue(undefined);
      } else if (dirty || visualParseError !== null) {
        const {issue} = inspectConfigSource(content);
        if (issue) { revealIssue(issue); return; }
        const result = loadVisualValuesFromYaml(content);
        if (!result.ok) {
          showNotification(
            t('config_management.visual_mode_unavailable_detail', { message: result.error }),
            'error'
          );
          return;
        }
      }

      setLastSearchedQuery('');
      setActiveTab(tab);
      optionalLocalStorage.setItem('config-management:tab', tab);
      if (tab === 'source' && requestedSection) {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete('section');
        nextParams.delete('subsection');
        nextParams.delete('field');
        setSearchParams(nextParams, { replace: true });
      }
    },
    [
      effectiveTab,
      applyVisualChangesToYaml,
      content,
      dirty,
      loadVisualValuesFromYaml,
      notifyConfigFailure,
      previewServerYaml,
      revealIssue,
      requestedSection,
      searchParams,
      setSearchParams,
      showNotification,
      t,
      visualDirty,
      visualParseError,
    ]
  );

  const locateSaveIssue = () => {
    if (!saveIssue?.field) return;
    setDiffModalOpen(false);
    if (effectiveTab === 'source') {
      const view = editorRef.current?.view;
      if (view) locateKey(view, saveIssue.field);
      return;
    }
    const location = saveIssue.visualField && locateConfigField(saveIssue.visualField);
    if (location && navigateVisual.current) navigateVisual.current(location);
    else handleTabChange('source', saveIssue.field);
  };

  // Search functionality
  const performSearch = useCallback((query: string, direction: 'next' | 'prev' = 'next') => {
    if (!query || !editorRef.current?.view) return;

    const view = editorRef.current.view;
    const doc = view.state.doc.toString();
    if (query.includes('.')) {
      const {document} = inspectConfigSource(doc);
      const key = document && findConfigKey(document, query.trim());
      if (key?.exact) {
        setSearchResults({current: 1, total: 1});
        view.dispatch({selection:{anchor:key.from, head:key.to},scrollIntoView:true});
        view.focus();
        return;
      }
    }
    const matches: number[] = [];
    const lowerQuery = query.toLowerCase();
    const lowerDoc = doc.toLowerCase();

    let pos = 0;
    while (pos < lowerDoc.length) {
      const index = lowerDoc.indexOf(lowerQuery, pos);
      if (index === -1) break;
      matches.push(index);
      pos = index + 1;
    }

    if (matches.length === 0) {
      setSearchResults({ current: 0, total: 0 });
      return;
    }

    // Find current match based on cursor position
    const selection = view.state.selection.main;
    const cursorPos = direction === 'prev' ? selection.from : selection.to;
    let currentIndex = 0;

    if (direction === 'next') {
      // Find next match after cursor
      for (let i = 0; i < matches.length; i++) {
        if (matches[i] >= cursorPos) {
          currentIndex = i;
          break;
        }
        // If no match after cursor, wrap to first
        if (i === matches.length - 1) {
          currentIndex = 0;
        }
      }
    } else {
      // Find previous match before cursor
      for (let i = matches.length - 1; i >= 0; i--) {
        if (matches[i] < cursorPos) {
          currentIndex = i;
          break;
        }
        // If no match before cursor, wrap to last
        if (i === 0) {
          currentIndex = matches.length - 1;
        }
      }
    }

    const matchPos = matches[currentIndex];
    setSearchResults({ current: currentIndex + 1, total: matches.length });

    // Scroll to and select the match
    view.dispatch({
      selection: { anchor: matchPos, head: matchPos + query.length },
      scrollIntoView: true,
    });
    view.focus();
  }, []);

  const handleSearchChange = useCallback((value: string) => {
    setSearchQuery(value);
    // Do not auto-search on each keystroke. Clear previous results when query changes.
    if (!value) {
      setSearchResults({ current: 0, total: 0 });
      setLastSearchedQuery('');
    } else {
      setSearchResults({ current: 0, total: 0 });
    }
  }, []);

  const executeSearch = useCallback(
    (direction: 'next' | 'prev' = 'next') => {
      if (!searchQuery) return;
      setLastSearchedQuery(searchQuery);
      performSearch(searchQuery, direction);
    },
    [searchQuery, performSearch]
  );

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        executeSearch(e.shiftKey ? 'prev' : 'next');
      }
    },
    [executeSearch]
  );

  const handlePrevMatch = useCallback(() => {
    if (!lastSearchedQuery) return;
    performSearch(lastSearchedQuery, 'prev');
  }, [lastSearchedQuery, performSearch]);

  const handleNextMatch = useCallback(() => {
    if (!lastSearchedQuery) return;
    performSearch(lastSearchedQuery, 'next');
  }, [lastSearchedQuery, performSearch]);

  useActionBarHeightVar(actionBarRef, '--config-action-bar-height', shouldRenderActionBar);

  const draftStatus: ConfigDraftStatus = {
    disconnected: disableControls,
    loading,
    saving,
    loadFailed: !!error,
    yamlUnavailable: hasVisualModeError,
    validationBlocked: hasVisualValidationErrors,
    dirty: isDirty,
    saved,
  };
  const handleReload = useConfigDraftReload(loadConfig, isDirty);
  const saveDisabled =
    disableControls ||
    loading ||
    saving ||
    !isDirty ||
    diffModalOpen ||
    hasVisualModeError ||
    hasVisualValidationErrors;

  const actionBar = (
    <ConfigDraftActionBar
      barRef={actionBarRef}
      connectionName={connectionName}
      status={draftStatus}
      saveDisabled={saveDisabled}
      onReload={handleReload}
      onSave={handleSave}
    />
  );

  // Preserve configuration bookmarks without mounting a second flow editor.
  if (requestedSection === 'flow-control') {
    return <Navigate to="/analytics/flow/config" replace />;
  }

  return (
    <div className={styles.container}>
      <div className={styles.pageHeader}>
        <h1 className={styles.pageTitle}>{t('config_management.title')}</h1>
        <div className={styles.tabBar}>
          <button
            type="button"
            className={`${styles.tabItem} ${effectiveTab === 'visual' ? styles.tabActive : ''}`}
            onClick={() => handleTabChange('visual')}
            disabled={saving || loading}
          >
            {t('config_management.tabs.visual', { defaultValue: '可视化编辑' })}
          </button>
          <button
            type="button"
            className={`${styles.tabItem} ${effectiveTab === 'source' ? styles.tabActive : ''}`}
            onClick={() => {
              const field = Object.entries(CONFIG_FIELDS).find(([id]) => id === requestedField)?.[1];
              handleTabChange('source', field ? canonicalYamlKey(field.yamlKey) : '');
            }}
            disabled={saving || loading}
          >
            {t('config_management.tabs.source', { defaultValue: '源代码编辑' })}
          </button>
        </div>
      </div>

      <div
        className={styles.workspaceShell}
        onFocus={shouldRenderActionBar && effectiveTab === 'visual' ? revealFocusedTextarea : undefined}
      >
        <div className={styles.content}>
          {error && (
            <div className="error-box">
              {error}
              {effectiveTab === 'visual' && rawGeneration !== null && (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={downloadRawConfig}
                  disabled={disableControls || loading || saving}
                >
                  <IconDownload size={16} />
                  {t('config_management.raw_download')}
                </Button>
              )}
            </div>
          )}
          {!error && blockingParseError && (
            <div className="error-box">
              {t('config_management.visual_mode_unavailable_detail', {
                message: blockingParseError,
              })}
            </div>
          )}

          {effectiveTab === 'visual' ? (
            <VisualConfigEditor
              navigateRef={navigateVisual}
              onOpenSource={(path) => handleTabChange('source', path)}
              supportsCompaction={supportsCompaction}
              supportsCodexVideo={supportsCodexVideo}
              values={visualValues}
              initialSection={requestedSection}
              initialSubsection={requestedSubsection}
              initialField={requestedField}
              dirtyFields={visualDirtyFields}
              sourceDirty={dirty}
              onNavigate={(location: ConfigLocation) => {
                const next = new URLSearchParams(searchParams);
                next.set('section', location.section);
                next.set('subsection', location.subsection);
                if (location.field) next.set('field', location.field);
                else next.delete('field');
                setSearchParams(next, { replace: true });
              }}
              validationErrors={visualValidationErrors}
              hasPayloadValidationErrors={visualHasPayloadValidationErrors}
              disabled={disableControls || loading || saving}
              onChange={setVisualValues}
            />
          ) : (
            <div className={styles.sourceWorkspace}>
              <div className={styles.sourceToolbar}>
                <div className={styles.searchInputWrapper}>
                  <Input
                    value={searchQuery}
                    onChange={(e) => handleSearchChange(e.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    placeholder={t('config_management.search_placeholder', {
                      defaultValue: '搜索配置内容...',
                    })}
                    disabled={disableControls || loading}
                    className={styles.searchInput}
                    rightElement={
                      <div className={styles.searchRight}>
                        {searchQuery && lastSearchedQuery === searchQuery && (
                          <span className={styles.searchCount}>
                            {searchResults.total > 0
                              ? `${searchResults.current} / ${searchResults.total}`
                              : t('config_management.search_no_results', {
                                  defaultValue: '无结果',
                                })}
                          </span>
                        )}
                        <button
                          type="button"
                          className={styles.searchButton}
                          onClick={() => executeSearch('next')}
                          disabled={!searchQuery || disableControls || loading}
                          title={t('config_management.search_button', { defaultValue: '搜索' })}
                        >
                          <IconSearch size={16} />
                        </button>
                      </div>
                    }
                  />
                </div>

                <div className={styles.searchActions}>
                  {rawGeneration !== null && (
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={downloadRawConfig}
                      disabled={disableControls || loading || saving}
                      title={t('config_management.raw_download')}
                      aria-label={t('config_management.raw_download')}
                    >
                      <IconDownload size={16} />
                    </Button>
                  )}
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handlePrevMatch}
                    disabled={
                      !searchQuery || lastSearchedQuery !== searchQuery || searchResults.total === 0
                    }
                    title={t('config_management.search_prev', { defaultValue: '上一个' })}
                  >
                    <IconChevronUp size={16} />
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={handleNextMatch}
                    disabled={
                      !searchQuery || lastSearchedQuery !== searchQuery || searchResults.total === 0
                    }
                    title={t('config_management.search_next', { defaultValue: '下一个' })}
                  >
                    <IconChevronDown size={16} />
                  </Button>
                </div>
              </div>

              <div className={styles.sourceInfo}>
                <select className="input" aria-label={t('core_config.jump')} value="" disabled={loading || !!error}
                  onChange={(event) => {
                    const view = editorRef.current?.view;
                    if (view && event.target.value) locateKey(view, event.target.value);
                  }}>
                  <option value="" disabled>{t('core_config.jump')}</option>
                  {YAML_SECTIONS.map(({id,path}) => <option value={path} key={path}>{t(`core_config.${id}`)}</option>)}
                </select>
                {sourceIssue ? (
                  <button type="button" aria-live="polite" className={styles.sourceError} onClick={() => revealIssue(sourceIssue)}>
                    {t(sourceIssue.duplicate ? 'config_management.save_error.duplicate_source' : 'core_config.syntax',
                      { line: sourceIssue.line, column: sourceIssue.column })}
                  </button>
                ) : missingPath ? (
                  <span role="status">{t('core_config.missing', {path: missingPath})}</span>
                ) : <span>{t('core_config.pathHint')}</span>}
              </div>

              <div className={styles.editorWrapper}>
                <Suspense fallback={<LoadingSpinner />}>
                  <LazyConfigSourceEditor
                    editorRef={editorRef}
                    onReady={view => {if (sourceTarget) locateKey(view, sourceTarget);}}
                    value={content}
                    onChange={handleChange}
                    editable={!disableControls && !loading && !saving}
                    placeholder={t('config_management.editor_placeholder')}
                  />
                </Suspense>
              </div>
            </div>
          )}
        </div>
      </div>

      {shouldRenderActionBar && typeof document !== 'undefined'
        ? createPortal(actionBar, document.body)
        : null}
      <DiffModal
        open={diffModalOpen}
        issue={saveIssue}
        onLocate={locateSaveIssue}
        notice={reviewNotice}
        onReload={() => {
          setDiffModalOpen(false);
          handleReload();
        }}
        original={serverYaml}
        modified={mergedYaml}
        onConfirm={handleConfirmSave}
        onCancel={() => setDiffModalOpen(false)}
        loading={saving}
        targetName={connectionName}
      />
    </div>
  );
}
