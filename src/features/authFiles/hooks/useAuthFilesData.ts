import { useCallback, useEffect, useRef, useState, type ChangeEvent, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { usePageTransitionLayer } from '@/components/common/PageTransitionLayer';
import {
  apiClient,
  authFilesApi,
  credentialUploadCollisionKey,
  credentialUploadName,
  isUnsafeCredentialUploadName,
} from '@/services/api';
import { useNotificationStore } from '@/stores';
import type { AuthFileItem } from '@/types';
import { formatFileSize } from '@/utils/format';
import { MAX_AUTH_FILE_SIZE } from '@/utils/constants';
import { downloadAuthFiles } from '../downloadActions';
import {
  getTypeLabel,
  isProblemAuthFile,
  isRuntimeOnlyAuthFile,
  normalizeProviderKey,
} from '@/features/authFiles/constants';

type DeleteAllOptions = {
  filter: string;
  problemOnly: boolean;
  disabledOnly: boolean;
  onResetFilterToAll: () => void;
  onResetProblemOnly: () => void;
  onResetDisabledOnly: () => void;
};

export type LoadFilesOptions = {
  background?: boolean;
};

export type UseAuthFilesDataOptions = {
  onFilesMutated?: (names?: string[]) => void;
};

export type UseAuthFilesDataResult = {
  files: AuthFileItem[];
  selectedFiles: Set<string>;
  selectionCount: number;
  loading: boolean;
  refreshing: boolean;
  error: string;
  uploading: boolean;
  deleting: string | null;
  deletingAll: boolean;
  statusUpdating: Record<string, boolean>;
  batchStatusUpdating: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  loadFiles: (options?: LoadFilesOptions) => Promise<void>;
  handleUploadClick: () => void;
  handleFileChange: (event: ChangeEvent<HTMLInputElement>) => Promise<void>;
  handleDelete: (name: string) => void;
  handleDeleteAll: (options: DeleteAllOptions) => void;
  handleDownload: (name: string) => Promise<void>;
  handleStatusToggle: (item: AuthFileItem, enabled: boolean) => Promise<void>;
  toggleSelect: (name: string) => void;
  selectAllVisible: (visibleFiles: AuthFileItem[]) => void;
  invertVisibleSelection: (visibleFiles: AuthFileItem[]) => void;
  deselectAll: () => void;
  batchDownload: (names: string[]) => Promise<void>;
  batchSetStatus: (names: string[], enabled: boolean) => Promise<void>;
  batchDelete: (names: string[]) => void;
};

export function useAuthFilesData(options?: UseAuthFilesDataOptions): UseAuthFilesDataResult {
  const { t } = useTranslation();
  const { showNotification, showConfirmation } = useNotificationStore();
  const onFilesMutated = options?.onFilesMutated;

  const [files, setFiles] = useState<AuthFileItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [uploading, setUploading] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deletingAll, setDeletingAll] = useState(false);
  const [statusUpdating, setStatusUpdating] = useState<Record<string, boolean>>({});
  const [batchStatusUpdating, setBatchStatusUpdating] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadPendingRef = useRef<symbol | null>(null);
  const isCurrentLayer = usePageTransitionLayer()?.isCurrentLayer ?? true;
  const connectionRevision = apiClient.getConnectionRevision();
  useEffect(() => {
    setUploading(false);
    return () => {
      uploadPendingRef.current = null;
    };
  }, [connectionRevision, isCurrentLayer]);
  const batchStatusPendingRef = useRef(false);
  const loadRequestIdRef = useRef(0);
  const invalidateInFlightLoads = useCallback(() => {
    loadRequestIdRef.current += 1;
    setLoading(false);
    setRefreshing(false);
  }, []);
  const onFilesMutatedRef = useRef(onFilesMutated);
  useEffect(() => {
    onFilesMutatedRef.current = onFilesMutated;
  }, [onFilesMutated]);
  const selectionCount = selectedFiles.size;
  const toggleSelect = useCallback((name: string) => {
    setSelectedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(name)) {
        next.delete(name);
      } else {
        next.add(name);
      }
      return next;
    });
  }, []);

  const selectAllVisible = useCallback((visibleFiles: AuthFileItem[]) => {
    const nextSelected = visibleFiles
      .filter((file) => !isRuntimeOnlyAuthFile(file))
      .map((file) => file.name);
    if (nextSelected.length === 0) return;
    setSelectedFiles((prev) => {
      const next = new Set(prev);
      nextSelected.forEach((name) => next.add(name));
      return next;
    });
  }, []);

  const invertVisibleSelection = useCallback((visibleFiles: AuthFileItem[]) => {
    const visibleNames = visibleFiles
      .filter((file) => !isRuntimeOnlyAuthFile(file))
      .map((file) => file.name);
    if (visibleNames.length === 0) return;

    setSelectedFiles((prev) => {
      const next = new Set(prev);
      visibleNames.forEach((name) => {
        if (next.has(name)) {
          next.delete(name);
        } else {
          next.add(name);
        }
      });
      return next;
    });
  }, []);

  const deselectAll = useCallback(() => {
    setSelectedFiles(new Set());
  }, []);

  const applyDeletedFiles = useCallback(
    (names: string[]) => {
      const deletedNames = Array.from(new Set(names.map((name) => name.trim()).filter(Boolean)));
      if (deletedNames.length === 0) return;

      invalidateInFlightLoads();
      onFilesMutatedRef.current?.(deletedNames);
      const deletedSet = new Set(deletedNames);
      setFiles((prev) => prev.filter((file) => !deletedSet.has(file.name)));
      setSelectedFiles((prev) => {
        if (prev.size === 0) return prev;
        let changed = false;
        const next = new Set<string>();
        prev.forEach((name) => {
          if (deletedSet.has(name)) {
            changed = true;
          } else {
            next.add(name);
          }
        });
        return changed ? next : prev;
      });
    },
    [invalidateInFlightLoads]
  );

  useEffect(() => {
    if (selectedFiles.size === 0) return;
    const existingNames = new Set(files.map((file) => file.name));
    setSelectedFiles((prev) => {
      let changed = false;
      const next = new Set<string>();
      prev.forEach((name) => {
        if (existingNames.has(name)) {
          next.add(name);
        } else {
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [files, selectedFiles.size]);

  const loadFiles = useCallback(
    async (options?: LoadFilesOptions) => {
      const background = options?.background === true;
      const requestId = ++loadRequestIdRef.current;
      const revision = apiClient.getConnectionRevision();

      if (background) {
        setRefreshing(true);
      } else {
        setLoading(true);
        setError('');
      }

      try {
        const data = await authFilesApi.list();
        if (requestId !== loadRequestIdRef.current || revision !== apiClient.getConnectionRevision()) {
          return;
        }
        setFiles(data?.files || []);
        setError('');
      } catch (err: unknown) {
        if (requestId !== loadRequestIdRef.current || revision !== apiClient.getConnectionRevision()) {
          return;
        }
        const errorMessage = err instanceof Error ? err.message : t('notification.refresh_failed');
        setError(errorMessage);
      } finally {
        if (requestId === loadRequestIdRef.current && revision === apiClient.getConnectionRevision()) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [t]
  );

  const handleUploadClick = useCallback(() => {
    if (uploadPendingRef.current) return;
    fileInputRef.current?.click();
  }, []);

  const handleFileChange = useCallback(
    async (event: ChangeEvent<HTMLInputElement>) => {
      const fileList = event.target.files;
      if (!fileList || fileList.length === 0) return;

      const filesToUpload = Array.from(fileList);
      const validFiles: File[] = [];
      const invalidFiles: string[] = [];
      const oversizedFiles: string[] = [];

      filesToUpload.forEach((file) => {
        if (!credentialUploadName(file.name).toLowerCase().endsWith('.json')) {
          invalidFiles.push(file.name);
          return;
        }
        if (file.size > MAX_AUTH_FILE_SIZE) {
          oversizedFiles.push(file.name);
          return;
        }
        validFiles.push(file);
      });

      if (invalidFiles.length > 0) {
        showNotification(t('auth_files.upload_error_json'), 'error');
      }
      if (oversizedFiles.length > 0) {
        showNotification(
          t('auth_files.upload_error_size', { maxSize: formatFileSize(MAX_AUTH_FILE_SIZE) }),
          'error'
        );
      }

      event.target.value = '';
      if (!validFiles.length || uploadPendingRef.current || !isCurrentLayer) return;
      if (validFiles.some((file) => isUnsafeCredentialUploadName(file.name))) {
        showNotification(t('auth_files.upload_unsafe_filename'), 'error');
        return;
      }
      const selected = new Map<string, string>();
      const duplicates = new Set<string>();
      for (const file of validFiles) {
        const name = credentialUploadName(file.name);
        const key = credentialUploadCollisionKey(name);
        const previous = selected.get(key);
        if (previous) {
          duplicates.add(previous);
          duplicates.add(name);
        }
        selected.set(key, name);
      }
      if (duplicates.size) {
        showNotification(
          t('auth_files.upload_duplicate_names', { names: [...duplicates].join(', ') }),
          'error'
        );
        return;
      }

      const revision = connectionRevision;
      if (!apiClient.isCurrentConnection(revision)) return;
      const request = Symbol();
      uploadPendingRef.current = request;
      setUploading(true);
      const isCurrent = () =>
        uploadPendingRef.current === request && apiClient.isCurrentConnection(revision);
      const finish = () => {
        if (uploadPendingRef.current !== request) return;
        uploadPendingRef.current = null;
        setUploading(false);
      };

      let inventory: string[];
      try {
        inventory = await authFilesApi.listUploadNames();
      } catch {
        if (isCurrent()) showNotification(t('auth_files.upload_inventory_failed'), 'error');
        finish();
        return;
      }
      if (!isCurrent()) {
        finish();
        return;
      }

      let submitted = false;
      const submit = async () => {
        if (submitted) return;
        submitted = true;
        if (!isCurrent()) {
          finish();
          return;
        }
        try {
          const result = await authFilesApi.uploadFiles(validFiles);
          if (!isCurrent()) return;
          const successCount = result.uploaded;

          if (successCount > 0) {
            const suffix = validFiles.length > 1 ? ` (${successCount}/${validFiles.length})` : '';
            showNotification(
              `${t('auth_files.upload_success')}${suffix}`,
              result.failed.length ? 'warning' : 'success'
            );
            // 不区分大小写的磁盘上，同一条凭据的列表名和上传回执名可能不同。
            const changed = new Set(result.files.map(credentialUploadCollisionKey));
            const affected = new Set(result.files);
            for (const name of inventory) {
              if (changed.has(credentialUploadCollisionKey(name))) affected.add(name);
            }
            onFilesMutatedRef.current?.(affected.size > 0 ? [...affected] : undefined);
            await loadFiles({ background: true });
            if (!isCurrent()) return;
          }

          if (result.failed.length > 0) {
            const details = result.failed.map((item) => `${item.name}: ${item.error}`).join('; ');
            showNotification(`${t('notification.upload_failed')}: ${details}`, 'error');
          }
        } catch (err: unknown) {
          if (!isCurrent()) return;
          const errorMessage = err instanceof Error ? err.message : 'Unknown error';
          showNotification(`${t('notification.upload_failed')}: ${errorMessage}`, 'error');
          await loadFiles({ background: true });
        } finally {
          finish();
        }
      };

      const overwritten = new Set<string>();
      let possibleCollision = false;
      for (const existing of inventory) {
        const incoming = selected.get(credentialUploadCollisionKey(existing));
        if (!incoming) continue;
        if (incoming !== existing) possibleCollision = true;
        overwritten.add(incoming === existing ? existing : `${incoming} → ${existing}`);
      }
      if (overwritten.size) {
        showConfirmation({
          title: t('auth_files.upload_button'),
          message: t(
            possibleCollision
              ? 'auth_files.upload_possible_overwrite'
              : 'auth_files.upload_overwrite_confirm',
            { names: [...overwritten].join(', ') }
          ),
          variant: 'danger',
          onConfirm: submit,
          onCancel: finish,
        });
        return;
      }
      await submit();
    },
    [connectionRevision, isCurrentLayer, loadFiles, showConfirmation, showNotification, t]
  );

  const handleDelete = useCallback(
    (name: string) => {
      const revision = apiClient.getConnectionRevision();
      showConfirmation({
        title: t('auth_files.delete_title', { defaultValue: 'Delete File' }),
        message: `${t('auth_files.delete_confirm')} "${name}" ?`,
        variant: 'danger',
        confirmText: t('common.confirm'),
        onConfirm: async () => {
          if (revision !== apiClient.getConnectionRevision()) return;
          setDeleting(name);
          try {
            const result = await authFilesApi.deleteFile(name);
            if (revision !== apiClient.getConnectionRevision()) return;
            if (!result.files.length) {
              showNotification(t('notification.delete_failed'), 'error');
              await loadFiles({ background: true });
              return;
            }
            applyDeletedFiles(result.files);
            showNotification(t('auth_files.delete_success'), 'success');
          } catch (err: unknown) {
            if (revision !== apiClient.getConnectionRevision()) return;
            const errorMessage = err instanceof Error ? err.message : '';
            showNotification(`${t('notification.delete_failed')}: ${errorMessage}`, 'error');
            await loadFiles({ background: true });
          } finally {
            setDeleting(null);
          }
        },
      });
    },
    [applyDeletedFiles, loadFiles, showConfirmation, showNotification, t]
  );

  const handleDeleteAll = useCallback(
    (deleteAllOptions: DeleteAllOptions) => {
      const {
        filter,
        problemOnly,
        disabledOnly,
        onResetFilterToAll,
        onResetProblemOnly,
        onResetDisabledOnly,
      } = deleteAllOptions;
      const isFiltered = filter !== 'all';
      const isProblemOnly = problemOnly === true;
      const isDisabledOnly = disabledOnly === true;
      const typeLabel = isFiltered ? getTypeLabel(t, filter) : t('auth_files.filter_all');
      const snapshotNames = files
        .filter((file) => {
          if (isRuntimeOnlyAuthFile(file)) return false;
          if (
            isFiltered &&
            normalizeProviderKey(String(file.type ?? file.provider ?? '')) !== filter
          ) {
            return false;
          }
          if (isProblemOnly && !isProblemAuthFile(file)) return false;
          if (isDisabledOnly && file.disabled !== true) return false;
          return true;
        })
        .map((file) => file.name);

      if (snapshotNames.length === 0) {
        let emptyMessage = t('auth_files.delete_filtered_none', { type: typeLabel });
        if (isDisabledOnly) {
          emptyMessage = t('auth_files.delete_filtered_result_none');
        } else if (isProblemOnly) {
          emptyMessage = isFiltered
            ? t('auth_files.delete_problem_filtered_none', { type: typeLabel })
            : t('auth_files.delete_problem_none');
        }
        showNotification(emptyMessage, 'info');
        return;
      }

      let confirmMessage = t('auth_files.delete_all_confirm');
      if (isDisabledOnly) {
        confirmMessage = t('auth_files.delete_filtered_result_confirm');
      } else if (isProblemOnly) {
        confirmMessage = isFiltered
          ? t('auth_files.delete_problem_filtered_confirm', { type: typeLabel })
          : t('auth_files.delete_problem_confirm');
      } else if (isFiltered) {
        confirmMessage = t('auth_files.delete_filtered_confirm', { type: typeLabel });
      }

      const revision = apiClient.getConnectionRevision();
      showConfirmation({
        title: t('auth_files.delete_all_title', { defaultValue: 'Delete All Files' }),
        message: confirmMessage,
        variant: 'danger',
        confirmText: t('common.confirm'),
        onConfirm: async () => {
          if (revision !== apiClient.getConnectionRevision()) return;
          setDeletingAll(true);
          try {
            // Always submit only the confirmed snapshot of selectable names so files
            // arriving while the dialog is open are never silently deleted.
            const result = await authFilesApi.deleteFiles(snapshotNames);
            if (revision !== apiClient.getConnectionRevision()) return;
            const success = result.files.length;
            const failed = snapshotNames.length - success;

            if (success > 0) {
              applyDeletedFiles(result.files);
            }

            if (success === 0) {
              showNotification(t('notification.delete_failed'), 'error');
              await loadFiles({ background: true });
              return;
            }
            if (failed > 0) {
              await loadFiles({ background: true });
              if (revision !== apiClient.getConnectionRevision()) return;
            }

            if (!isFiltered && !isProblemOnly && !isDisabledOnly) {
              if (failed === 0) {
                showNotification(t('auth_files.delete_all_success'), 'success');
              } else {
                showNotification(
                  t('auth_files.delete_filtered_partial', {
                    success,
                    failed,
                    type: t('auth_files.filter_all'),
                  }),
                  'warning'
                );
              }
              return;
            }

            if (failed === 0 && isDisabledOnly) {
              showNotification(
                t('auth_files.delete_filtered_result_success', { count: success }),
                'success'
              );
            } else if (failed === 0 && isProblemOnly) {
              showNotification(
                isFiltered
                  ? t('auth_files.delete_problem_filtered_success', {
                      count: success,
                      type: typeLabel,
                    })
                  : t('auth_files.delete_problem_success', { count: success }),
                'success'
              );
            } else if (failed === 0) {
              showNotification(
                t('auth_files.delete_filtered_success', { count: success, type: typeLabel }),
                'success'
              );
            } else if (isDisabledOnly) {
              showNotification(
                t('auth_files.delete_filtered_result_partial', { success, failed }),
                'warning'
              );
            } else if (isProblemOnly) {
              showNotification(
                isFiltered
                  ? t('auth_files.delete_problem_filtered_partial', {
                      success,
                      failed,
                      type: typeLabel,
                    })
                  : t('auth_files.delete_problem_partial', { success, failed }),
                'warning'
              );
            } else {
              showNotification(
                t('auth_files.delete_filtered_partial', { success, failed, type: typeLabel }),
                'warning'
              );
            }

            if (isFiltered) {
              onResetFilterToAll();
            }
            if (isProblemOnly) {
              onResetProblemOnly();
            }
            if (isDisabledOnly) {
              onResetDisabledOnly();
            }
          } catch (err: unknown) {
            if (revision !== apiClient.getConnectionRevision()) return;
            const errorMessage = err instanceof Error ? err.message : '';
            showNotification(`${t('notification.delete_failed')}: ${errorMessage}`, 'error');
            await loadFiles({ background: true });
          } finally {
            setDeletingAll(false);
          }
        },
      });
    },
    [applyDeletedFiles, files, loadFiles, showConfirmation, showNotification, t]
  );

  const handleDownload = useCallback(
    async (name: string) => {
      const result = await downloadAuthFiles([name]);
      if (!result) return;
      if (result.success) {
        showNotification(t('auth_files.download_success'), 'success');
      } else {
        const [error] = result.failures;
        const detail = error instanceof Error ? `: ${error.message}` : '';
        showNotification(`${t('notification.download_failed')}${detail}`, 'error');
      }
    },
    [showNotification, t]
  );

  const handleStatusToggle = useCallback(
    async (item: AuthFileItem, enabled: boolean) => {
      const revision = apiClient.getConnectionRevision();
      const name = item.name;
      const nextDisabled = !enabled;
      const previousDisabled = item.disabled === true;

      setStatusUpdating((prev) => ({ ...prev, [name]: true }));
      invalidateInFlightLoads();
      setFiles((prev) => prev.map((f) => (f.name === name ? { ...f, disabled: nextDisabled } : f)));

      try {
        const index = item.authIndex ?? item.auth_index;
        const res = await authFilesApi.setStatus(
          name,
          nextDisabled,
          typeof index === 'string' ? index : undefined
        );
        if (revision !== apiClient.getConnectionRevision()) return;
        invalidateInFlightLoads();
        setFiles((prev) =>
          prev.map((f) => (f.name === name ? { ...f, disabled: res.disabled } : f))
        );
        showNotification(
          enabled
            ? t('auth_files.status_enabled_success', { name })
            : t('auth_files.status_disabled_success', { name }),
          'success'
        );
      } catch (err: unknown) {
        if (revision !== apiClient.getConnectionRevision()) return;
        const errorMessage = err instanceof Error ? err.message : '';
        setFiles((prev) =>
          prev.map((f) => (f.name === name ? { ...f, disabled: previousDisabled } : f))
        );
        showNotification(`${t('notification.update_failed')}: ${errorMessage}`, 'error');
      } finally {
        setStatusUpdating((prev) => {
          if (!prev[name]) return prev;
          const next = { ...prev };
          delete next[name];
          return next;
        });
      }
    },
    [invalidateInFlightLoads, showNotification, t]
  );

  const batchSetStatus = useCallback(
    async (names: string[], enabled: boolean) => {
      if (batchStatusPendingRef.current) return;

      const uniqueNames = Array.from(new Set(names));
      if (uniqueNames.length === 0) return;
      if (uniqueNames.some((name) => statusUpdating[name] === true)) return;

      const originalDisabled = new Map(
        files
          .filter((file) => uniqueNames.includes(file.name))
          .map((file) => [file.name, file.disabled === true])
      );
      const targetNames = new Set(originalDisabled.keys());
      const targetNameList = Array.from(targetNames);
      if (targetNameList.length === 0) return;

      const nextDisabled = !enabled;
      const revision = apiClient.getConnectionRevision();

      batchStatusPendingRef.current = true;
      setBatchStatusUpdating(true);
      invalidateInFlightLoads();
      setStatusUpdating((prev) => {
        const next = { ...prev };
        targetNameList.forEach((name) => {
          next[name] = true;
        });
        return next;
      });
      setFiles((prev) =>
        prev.map((file) =>
          targetNames.has(file.name) ? { ...file, disabled: nextDisabled } : file
        )
      );

      try {
        const results = await Promise.allSettled(
          targetNameList.map((name) => {
            const file = files.find((candidate) => candidate.name === name);
            const index = file?.authIndex ?? file?.auth_index;
            return authFilesApi.setStatus(
              name,
              nextDisabled,
              typeof index === 'string' ? index : undefined
            );
          })
        );
        if (revision !== apiClient.getConnectionRevision()) return;
        invalidateInFlightLoads();

        let successCount = 0;
        let failCount = 0;
        const failedNames = new Set<string>();
        const confirmedDisabled = new Map<string, boolean>();

        results.forEach((result, index) => {
          const name = targetNameList[index];
          if (result.status === 'fulfilled') {
            successCount++;
            confirmedDisabled.set(name, result.value.disabled);
          } else {
            failCount++;
            failedNames.add(name);
          }
        });

        setFiles((prev) =>
          prev.map((file) => {
            if (failedNames.has(file.name)) {
              return { ...file, disabled: originalDisabled.get(file.name) === true };
            }
            if (confirmedDisabled.has(file.name)) {
              return { ...file, disabled: confirmedDisabled.get(file.name) };
            }
            return file;
          })
        );

        if (failCount === 0) {
          showNotification(
            t('auth_files.batch_status_success', { count: successCount }),
            'success'
          );
        } else {
          showNotification(
            t('auth_files.batch_status_partial', { success: successCount, failed: failCount }),
            'warning'
          );
        }

        deselectAll();
      } finally {
        batchStatusPendingRef.current = false;
        setBatchStatusUpdating(false);
        setStatusUpdating((prev) => {
          const next = { ...prev };
          targetNameList.forEach((name) => {
            delete next[name];
          });
          return next;
        });
      }
    },
    [deselectAll, files, invalidateInFlightLoads, showNotification, statusUpdating, t]
  );

  const batchDownload = useCallback(
    async (names: string[]) => {
      if (names.length === 0) return;
      const result = await downloadAuthFiles(names);
      if (!result) return;
      const successCount = result.success;
      const failCount = result.failures.length;

      if (failCount === 0) {
        showNotification(
          t('auth_files.batch_download_success', { count: successCount }),
          'success'
        );
      } else {
        showNotification(
          t('auth_files.batch_download_partial', { success: successCount, failed: failCount }),
          'warning'
        );
      }
      deselectAll();
    },
    [deselectAll, showNotification, t]
  );

  const batchDelete = useCallback(
    (names: string[]) => {
      const uniqueNames = Array.from(new Set(names));
      if (uniqueNames.length === 0) return;

      const revision = apiClient.getConnectionRevision();
      showConfirmation({
        title: t('auth_files.batch_delete_title'),
        message: t('auth_files.batch_delete_confirm', { count: uniqueNames.length }),
        variant: 'danger',
        confirmText: t('common.confirm'),
        onConfirm: async () => {
          if (revision !== apiClient.getConnectionRevision()) return;
          setDeletingAll(true);
          try {
            const result = await authFilesApi.deleteFiles(uniqueNames);
            if (revision !== apiClient.getConnectionRevision()) return;
            const success = result.files.length;
            const failed = uniqueNames.length - success;
            if (success > 0) {
              applyDeletedFiles(result.files);
            }

            if (success === 0) {
              showNotification(t('notification.delete_failed'), 'error');
              await loadFiles({ background: true });
            } else if (failed === 0) {
              showNotification(
                `${t('auth_files.delete_all_success')} (${success})`,
                'success'
              );
            } else {
              showNotification(
                t('auth_files.delete_filtered_partial', {
                  success,
                  failed,
                  type: t('auth_files.filter_all'),
                }),
                'warning'
              );
              await loadFiles({ background: true });
            }
          } catch (err: unknown) {
            if (revision !== apiClient.getConnectionRevision()) return;
            const errorMessage = err instanceof Error ? err.message : '';
            showNotification(`${t('notification.delete_failed')}: ${errorMessage}`, 'error');
            await loadFiles({ background: true });
          } finally {
            setDeletingAll(false);
          }
        },
      });
    },
    [applyDeletedFiles, loadFiles, showConfirmation, showNotification, t]
  );

  return {
    files,
    selectedFiles,
    selectionCount,
    loading,
    refreshing,
    error,
    uploading,
    deleting,
    deletingAll,
    statusUpdating,
    batchStatusUpdating,
    fileInputRef,
    loadFiles,
    handleUploadClick,
    handleFileChange,
    handleDelete,
    handleDeleteAll,
    handleDownload,
    handleStatusToggle,
    toggleSelect,
    selectAllVisible,
    invertVisibleSelection,
    deselectAll,
    batchDownload,
    batchSetStatus,
    batchDelete,
  };
}
