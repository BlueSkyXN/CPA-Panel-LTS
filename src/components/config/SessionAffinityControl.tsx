import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select } from '@/components/ui/Select';
import { apiClient } from '@/services/api/client';
import { useNotificationStore } from '@/stores';
import { FieldShell } from './ConfigFieldShells';
import styles from './SessionAffinityControl.module.scss';

type Target = 'session_id' | 'auth_index' | 'name';

interface Result {
  removed: number;
  cache_removed: number;
  lcp_removed: number;
  active: boolean;
}

export function SessionAffinityControl({ disabled }: { disabled?: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  const confirm = useNotificationStore((state) => state.showConfirmation);
  const [target, setTarget] = useState<Target>('session_id');
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [resultError, setResultError] = useState(false);
  const generation = useRef(apiClient.getConnectionGeneration());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const section = 'config_management.visual.sections.network';
  const options = (['session_id', 'auth_index', 'name'] as const).map((kind) => ({
    value: kind,
    label: t(`${section}.affinity_${kind}`),
  }));

  function ask() {
    const identity = value.trim();
    const owner = generation.current;
    if (!identity || busy || disabled || !apiClient.isCurrentConnection(owner)) return;
    const connection = apiClient.captureConnection();
    const label = options.find((option) => option.value === target)?.label;
    confirm({
      title: t(`${section}.affinity_clear`),
      message: t(`${section}.affinity_confirm`, { label, value: identity }),
      variant: 'danger',
      confirmText: t('common.confirm'),
      onConfirm: async () => {
        if (!mounted.current || !apiClient.isCurrentConnection(owner)) return;
        setBusy(true);
        setResult('');
        setResultError(false);
        try {
          const response = await connection.delete<Result>('/routing/session-affinity', {
            params: { [target]: identity },
          });
          if (mounted.current && apiClient.isCurrentConnection(owner)) {
            setResultError(false);
            setResult(
              response.active
                ? t(`${section}.affinity_result`, { ...response })
                : t(`${section}.affinity_inactive`)
            );
          }
        } catch (error) {
          if (mounted.current && apiClient.isCurrentConnection(owner)) {
            setResultError(true);
            setResult(error instanceof Error ? error.message : String(error));
          }
        } finally {
          if (mounted.current) setBusy(false);
        }
      },
    });
  }

  const visibleResult = apiClient.isCurrentConnection(generation.current) ? result : '';

  return (
    <div className={styles.panel}>
      <div className={styles.fields}>
        <FieldShell label={t(`${section}.affinity_target`)} htmlFor={id}>
          <Select
            id={id}
            ariaLabel={t(`${section}.affinity_target`)}
            value={target}
            options={options}
            disabled={disabled || busy}
            onChange={(kind) => {
              setTarget(kind as Target);
              setValue('');
              setResult('');
              setResultError(false);
            }}
          />
        </FieldShell>
        <Input
          label={options.find((option) => option.value === target)?.label}
          value={value}
          disabled={disabled || busy}
          onChange={(event) => {
            generation.current = apiClient.getConnectionGeneration();
            setValue(event.target.value);
            setResult('');
            setResultError(false);
          }}
        />
      </div>
      <div className={styles.actions}>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={disabled || busy || !value.trim()}
          onClick={ask}
        >
          {t(`${section}.affinity_clear`)}
        </Button>
      </div>
      <div role="status" className={visibleResult && resultError ? 'error-box' : styles.status}>
        {visibleResult}
      </div>
    </div>
  );
}
