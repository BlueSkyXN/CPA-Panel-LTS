import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Select } from '@/components/ui/Select';
import { SelectionCheckbox } from '@/components/ui/SelectionCheckbox';
import { Button } from '@/components/ui/Button';
import { IconChevronDown, IconPlus, IconTrash2 } from '@/components/ui/icons';
import {
  CORE_FIELDS,
  DESKTOP_TOOLS,
  type CoreFieldId,
  type CoreFieldSpec,
} from '@/types/coreConfigFields';
import { fallbackRows, listLines, type FallbackDraft } from '@/utils/coreConfigValues';
import type { ConfigFieldsProps } from './ConfigFieldControls';
import { FieldShell } from './ConfigFieldShells';
import styles from './CoreConfigField.module.scss';

export function CoreConfigField({
  field,
  values,
  onChange,
  disabled,
  validationErrors,
}: ConfigFieldsProps & { field: CoreFieldId }) {
  const { t } = useTranslation();
  const id = useId();
  const spec: CoreFieldSpec = CORE_FIELDS[field];
  const label = t(`core_config.fields.${field}`);
  const raw = values[field];
  const value = raw ?? '';
  const set = (next: string) => onChange({ [field]: next });
  const validation = validationErrors?.[field];
  const error = validation && t(`config_management.visual.validation.${validation}`);
  const hint = spec.hint
    ? t(`core_config.hints.${spec.hint}`)
    : spec.kind === 'duration'
      ? t('core_config.duration')
      : spec.kind === 'list'
        ? t('core_config.list')
        : undefined;
  const describedBy =
    [error && id + '-error', hint && id + '-hint'].filter(Boolean).join(' ') || undefined;
  const attrs = { disabled, 'aria-invalid': Boolean(error), 'aria-describedby': describedBy };
  const inherit = t('core_config.inherit');
  const renderControl = () => {
    if (raw === null) return <span className={styles.locked}>{t('core_config.unsupported')}</span>;
    if (spec.kind === 'boolean')
      return (
        <div
          className={styles.options}
          role="group"
          aria-labelledby={id + '-label'}
          aria-describedby={describedBy}
        >
          {['', 'true', 'false'].map((choice) => (
            <button
              type="button"
              disabled={disabled}
              key={choice}
              aria-pressed={choice === value}
              onClick={() => set(choice)}
            >
              {choice ? t(`core_config.${choice}`) : inherit}
            </button>
          ))}
        </div>
      );
    if (spec.choices)
      return (
        <Select
          id={id}
          ariaLabelledBy={id + '-label'}
          ariaDescribedBy={describedBy}
          ariaInvalid={Boolean(error)}
          options={[
            { value: '', label: inherit },
            ...spec.choices.map((item) => ({ value: item, label: item })),
          ]}
          value={value}
          onChange={set}
          disabled={disabled}
          fullWidth
        />
      );
    if (spec.kind === 'tools') {
      const selected = listLines(value);
      return (
        <details className={styles.tools} open={error ? true : undefined}>
          <summary className={styles.toolsSummary}>
            <span>{t('core_config.tools', { count: selected.length })}</span>
            <IconChevronDown size={16} className={styles.toolsChevron} aria-hidden="true" />
          </summary>
          <div className={styles.toolsBody}>
            <div
              className={styles.checks}
              role="group"
              aria-labelledby={id + '-label'}
              aria-describedby={describedBy}
            >
              {DESKTOP_TOOLS.map((item) => (
                <SelectionCheckbox
                  key={item}
                  className={styles.toolCheck}
                  labelClassName={styles.toolCheckLabel}
                  disabled={disabled}
                  checked={selected.includes(item)}
                  label={item}
                  onChange={() =>
                    set(
                      DESKTOP_TOOLS.filter((tool) =>
                        tool === item ? !selected.includes(tool) : selected.includes(tool)
                      ).join('\n') || '[]'
                    )
                  }
                />
              ))}
            </div>
            <div className={styles.toolsFooter}>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={disabled || !value}
                onClick={() => set('')}
              >
                {inherit}
              </Button>
            </div>
          </div>
        </details>
      );
    }
    if (spec.kind === 'triggers') {
      const selected = listLines(value);
      return (
        <div
          className={styles.checks}
          role="group"
          aria-labelledby={id + '-label'}
          aria-describedby={describedBy}
        >
          {['usage-limit', 'capacity'].map((item) => (
            <SelectionCheckbox
              key={item}
              className={styles.triggerCheck}
              labelClassName={styles.triggerCheckLabel}
              disabled={disabled}
              checked={selected.includes(item)}
              label={t(`core_config.${item}`)}
              onChange={(checked) =>
                set(
                  (checked ? [...selected, item] : selected.filter((v) => v !== item)).join('\n')
                )
              }
            />
          ))}
        </div>
      );
    }
    if (spec.kind === 'mappings') {
      const rows = fallbackRows(value);
      const update = (next: FallbackDraft[]) => set(JSON.stringify(next));
      const patch = (i: number, next: Partial<FallbackDraft>) =>
        update(rows.map((r, j) => (i === j ? { ...r, ...next } : r)));
      return (
        <div
          className={styles.rows}
          role="group"
          aria-labelledby={id + '-label'}
          aria-describedby={describedBy}
        >
          {rows.map((row, i) => (
            <div key={i} className={styles.mapping}>
              <label>
                {t('core_config.from')}
                <input
                  className="input"
                  {...attrs}
                  value={row.from}
                  onChange={(event) => patch(i, { from: event.target.value })}
                />
              </label>
              <label>
                {t('core_config.to')}
                <textarea
                  rows={2}
                  className="input"
                  {...attrs}
                  value={row.targets}
                  onChange={(event) => patch(i, { targets: event.target.value })}
                />
              </label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                aria-label={t('core_config.remove', { count: i + 1 })}
                onClick={() => update(rows.filter((_, j) => i !== j))}
              >
                <IconTrash2 size={16} />
              </Button>
            </div>
          ))}
          <div className={styles.actions}>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={disabled}
              onClick={() => update([...rows, { from: '', targets: '' }])}
            >
              <IconPlus size={14} />
              {t('core_config.add')}
            </Button>
            {value && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => set('')}
              >
                {inherit}
              </Button>
            )}
          </div>
        </div>
      );
    }
    if (spec.kind === 'list' || spec.kind === 'multiline') {
      return (
        <textarea
          id={id}
          className={`input ${styles.textarea}`}
          {...attrs}
          rows={spec.kind === 'list' ? 3 : 5}
          value={value}
          placeholder={inherit}
          spellCheck={false}
          onChange={(event) => set(event.target.value)}
        />
      );
    }
    return (
      <input
        id={id}
        className="input"
        {...attrs}
        value={value}
        placeholder={inherit}
        autoComplete="off"
        spellCheck={false}
        inputMode={spec.kind === 'port' ? 'numeric' : undefined}
        onChange={(event) => set(event.target.value)}
      />
    );
  };
  return (
    <div className={styles.field}>
      <FieldShell
        label={label}
        labelId={id + '-label'}
        htmlFor={id}
        hint={hint}
        hintId={id + '-hint'}
        error={error}
        errorId={id + '-error'}
      >
        {renderControl()}
      </FieldShell>
      <code dir="ltr">{spec.path}</code>
    </div>
  );
}
