import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Collapsible } from '@/components/ui/Collapsible/Collapsible';
import { IconInfo, IconSlidersHorizontal } from '@/components/ui/icons';
import { Modal } from '@/components/ui/Modal';
import { Sheet } from '@/components/ui/Sheet';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useThemeStore } from '@/stores/useThemeStore';
import { FlowTrendChart, type TrendLine } from './FlowTrendChart';
import { MAX_FLOW_SAMPLES, type FlowPoint } from './history';
import {
  assignFlowSlots, buildFlowSeries, FLOW_GROUPS, MAX_FLOW_LINES, OTHER_FLOW_LINE,
  type FlowMetric,
} from './grouping';
import type { FlowCapabilities, FlowView } from './model';
import type { FlowLiveState } from './useStatus';
import styles from './FlowTrend.module.scss';

type Props = {
  history: FlowPoint[];
  liveState: FlowLiveState;
  data: FlowCapabilities | null;
  view: FlowView;
  setView: (view: FlowView) => void;
};

const metrics = ['overview', 'requests', 'attempts', 'waiting'] as const;
const metricKeys = { overview: 'trend_overview', requests: 'active_requests', attempts: 'active_attempts', waiting: 'waiting' };
const palette = ['#2563ce', '#0b8a77', '#a355d4', '#cb640e', '#cb3965', '#617d28', '#5559bd', '#985d48'];
const darkPalette = ['#74adff', '#39d3b2', '#cc99ff', '#ffac56', '#ff87a7', '#bbd669', '#a4a7ff', '#e8a380'];
const strokes = ['solid', 'dashed', 'dotted'] as const;

function LineMark({ line }: { line: TrendLine }) {
  return <i className={styles.mark} aria-hidden="true" style={{ borderColor: line.color, borderTopStyle: line.stroke }} />;
}

type PickerProps = {
  view: ReturnType<typeof buildFlowSeries>;
  lines: TrendLine[];
  groupLabel: (id: string) => string;
  automatic: boolean;
  inSheet: boolean;
  onChange: (ids: string[] | null) => void;
  heading: string;
};

function LinePicker({ view, lines, groupLabel, automatic, inSheet, onChange, heading }: PickerProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const focusedControl = useRef<HTMLElement | null>(null);
  const activeMode = useRef<HTMLButtonElement>(null);

  // 滚动采样可能移除选项或使其禁用。只在焦点随控件失效时回到当前模式。
  useLayoutEffect(() => {
    const control = focusedControl.current;
    if (!control || (control.isConnected && !control.matches(':disabled'))) return;
    focusedControl.current = null;
    if (document.activeElement === document.body || document.activeElement === control) {
      activeMode.current?.focus({ preventScroll: true });
    }
  });

  const query = search.trim().toLocaleLowerCase();
  const picked = view.visible;
  const visible = new Map(lines.map(line => [line.id, line]));
  const showSearch = view.options.length > 6 || search.length > 0;
  // Always keep manual selections reachable, even when they age out of the top 128.
  const ids = automatic
    ? new Set([...visible.keys(), ...view.options])
    : new Set([...view.options.slice(0, 128 - MAX_FLOW_LINES), ...picked, ...view.options]);
  const rows = [];
  for (const id of ids) {
    const label = visible.get(id)?.label ?? groupLabel(id);
    if (!query || label.toLocaleLowerCase().includes(query)) rows.push({ id, label });
    if (rows.length === 128) break;
  }
  return (
    <div className={styles.picker} onFocusCapture={event => {
      if (inSheet) focusedControl.current = event.target;
    }}>
      <div className={styles.pickerBar}>
        <div className={styles.mode} role="group" aria-label={t('flow_control.trend_lines')}>
          <button ref={automatic ? activeMode : null} type="button" aria-pressed={automatic} onClick={() => onChange(null)}>
            {t('flow_control.trend_auto_lines')}
          </button>
          <button ref={automatic ? null : activeMode} type="button" aria-pressed={!automatic} onClick={() => onChange(picked)}>
            {t('flow_control.trend_manual_lines')}
          </button>
        </div>
        <span className={styles.count}>{picked.length}/{MAX_FLOW_LINES}</span>
        <button type="button" className={styles.clear} onClick={() => onChange([])} disabled={!picked.length}>
          {t('flow_control.trend_clear_lines')}
        </button>
      </div>
      {showSearch && (
        <input
          className={styles.search}
          type="search"
          aria-label={t('flow_control.trend_search_lines')}
          placeholder={t('flow_control.trend_search_lines')}
          value={search}
          onChange={event => setSearch(event.target.value)}
        />
      )}
      <div className={styles.columns}>
        <span>{heading}</span>
        <span>{t('flow_control.trend_current')}</span>
        <span>{t('flow_control.trend_peak')}</span>
      </div>
      <div className={styles.list}>
        {rows.map(({ id, label }) => {
          const line = visible.get(id);
          const other = id === OTHER_FLOW_LINE;
          const { current, peak } = view.reading(id);
          const checked = picked.includes(id);
          return (
            <label key={id} className={styles.row} data-active={!!line} data-series-label={line?.label}>
              <span className={styles.identity}>
                {!other && (
                  <input
                    type="checkbox"
                    checked={checked}
                    aria-label={label}
                    disabled={!checked && picked.length >= MAX_FLOW_LINES}
                    onChange={event => onChange(event.target.checked ? [...picked, id] : picked.filter(value => value !== id))}
                  />
                )}
                {line && <LineMark line={line} />}
                <span title={label}>{label}</span>
              </span>
              <strong>{current ?? '—'}</strong>
              <span>{peak ?? '—'}</span>
            </label>
          );
        })}
        {!rows.length && <p className={styles.message} role="status">{t(query ? 'flow_control.trend_no_results' : 'flow_control.trend_no_matches')}</p>}
      </div>
    </div>
  );
}

function CompactPicker({ count, children }: { count: number; children: ReactNode }) {
  const { t } = useTranslation();
  const [linesOpen, setLinesOpen] = useState(false);
  // A changing close callback would restart the sheet animation on each live sample.
  const closeLines = useCallback(() => setLinesOpen(false), []);
  return (
    <>
      <Button size="sm" variant="secondary" aria-haspopup="dialog" onClick={() => setLinesOpen(true)}>
        <IconSlidersHorizontal size={14} /> {t('flow_control.trend_choose_lines', { count, limit: MAX_FLOW_LINES })}
      </Button>
      <Sheet className={styles.selectionSheet} open={linesOpen} onClose={closeLines} title={t('flow_control.trend_lines')}>
        {children}
      </Sheet>
    </>
  );
}

export function FlowTrend({ history, liveState, data, view: observationView, setView }: Props) {
  const { t, i18n } = useTranslation();
  const [metric, setMetric] = useState<FlowMetric | 'overview'>('overview');
  const [selected, setSelected] = useState<string[] | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [previousSlots, setSlots] = useState<string[]>([]);
  const compact = useMediaQuery('(max-width: 1080px)');
  const dark = useThemeStore(state => state.theme) === 'aurora-nebula';
  const colors = dark ? darkPalette : palette;
  const supported = data?.features?.includes('on-demand-grouped-summary') === true;
  const dimension = supported && observationView !== 'total' ? observationView : null;
  const activeMetric = metric === 'overview' ? 'attempts' : metric;
  const view = useMemo(() => dimension ? buildFlowSeries(history, activeMetric, dimension, selected) : null,
    [history, activeMetric, dimension, selected]);
  const slots = assignFlowSlots(previousSlots, view?.visible ?? []);
  if (slots !== previousSlots) setSlots(slots);
  const detailedTime = history.some((point, index) => index > 0 && point.sampledAt - history[index - 1].sampledAt < 1000);
  const clock = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit',
    ...(detailedTime ? { fractionalSecondDigits: 3 } : {}),
  }), [i18n.language, detailedTime]);
  const groupLabel = (id: string) => {
    if (id === OTHER_FLOW_LINE) return t('flow_control.trend_other');
    const values: string[] = JSON.parse(id);
    if (dimension === 'model') {
      const [stage, provider, model] = values;
      const prefix = stage === 'request' && metric !== 'requests' ? t('flow_control.trend_public_model') : provider;
      return [prefix, model || t('flow_control.v3_unknown')].filter(Boolean).join(' · ');
    }
    const ref = values[0];
    if (!ref) return t('flow_control.v3_unknown');
    if (dimension === 'key' && ref === 'anonymous') return t('flow_control.anonymous');
    if (dimension === 'provider') return ref;
    const refs = dimension === 'account' ? data?.accounts : data?.keys;
    return refs?.find(item => item.ref === ref)?.label ?? ref.slice(0, 12);
  };
  const metricLabel = (value: FlowMetric | 'overview') => t(`flow_control.${metricKeys[value]}`);
  const changeView = (next: FlowView) => {
    if (next !== 'total' && metric === 'overview') setMetric('attempts');
    if ((next === 'account' || next === 'provider') && metric === 'requests') setMetric('attempts');
    setSelected(null);
    setSlots([]);
    setView(next);
  };
  const lines: TrendLine[] = view ? view.series.map(line => {
    const slot = slots.indexOf(line.id);
    return {
      ...line, label: groupLabel(line.id),
      color: slot < 0 ? (dark ? '#b0bbc8' : '#667085') : colors[slot],
      stroke: slot < 0 ? 'dotted' : strokes[slot % strokes.length],
    };
  }) : (['requests', 'attempts', 'waiting'] as const).map((id, index) => ({
    id, label: metricLabel(id), color: colors[[0, 2, 3][index]], stroke: strokes[index],
    values: history.map(point => point[id]),
  })).filter(line => metric === 'overview' || line.id === metric);
  const hasValues = lines.some(line => line.values.some(value => value !== null));
  const hasHistory = history.length > 0;
  const showPlot = history.length > 1 && hasValues;
  const picker = view && hasHistory && (
    <LinePicker
      key={`${dimension}-${metric}`}
      view={view}
      lines={lines}
      groupLabel={groupLabel}
      automatic={selected === null}
      inSheet={compact}
      onChange={setSelected}
      heading={t(dimension === 'model' && metric === 'requests' ? 'flow_control.trend_public_model' : `flow_control.trend_by_${dimension}`)}
    />
  );
  return (
    <section className={styles.panel} data-testid="flow-trend" data-grouped={!!dimension} data-view={observationView}
      data-samples={history.length} aria-label={t('flow_control.trend_title')}>
      <div className={styles.toolbar}>
        <div className={styles.title}>
          <div className={styles.heading}>
            <h3>{t('flow_control.trend_title')}</h3>
            <button type="button" className={styles.info} aria-label={t('analytics.scope_details')} onClick={() => setHelpOpen(true)}>
              <IconInfo size={16} />
            </button>
          </div>
          <span className={styles.status} data-live={liveState}>{t(`flow_control.live_${liveState}`)}</span>
          <span className={styles.count}>{t('flow_control.trend_samples', { count: history.length, limit: MAX_FLOW_SAMPLES })}</span>
        </div>
        <div className={styles.filters}>
          <label>
            {t('flow_control.trend_view')}
            <select value={supported ? observationView : 'total'} onChange={event => changeView(event.target.value as FlowView)}>
              <option value="total">{t('flow_control.trend_total')}</option>
              {FLOW_GROUPS.map(value => <option key={value} value={value} disabled={!supported}>{t(`flow_control.trend_by_${value}`)}</option>)}
            </select>
          </label>
          <label>
            {t('flow_control.trend_metric')}
            <select value={metric} onChange={event => {
              setMetric(event.target.value as FlowMetric | 'overview');
              setSelected(null);
            }}>
              {metrics.map(value => <option key={value} value={value}
                disabled={(!!dimension && value === 'overview') || ((dimension === 'account' || dimension === 'provider') && value === 'requests')}>{metricLabel(value)}</option>)}
            </select>
          </label>
        </div>
      </div>
      {!supported && <p className={styles.message}>{t('flow_control.trend_upgrade')}</p>}
      {supported && hasHistory && <p className={styles.reset}>{t('flow_control.trend_view_reset')}</p>}
      {view && view.incomplete > 0 && <p className={styles.warning} role="status">{t('flow_control.trend_incomplete')}</p>}
      <div className={styles.body} data-split={!!picker && !compact} data-empty={!hasHistory}>
        <div className={styles.plot}>
          {showPlot ? <FlowTrendChart history={history} lines={lines} formatTime={clock.format} /> : (
            <p className={styles.empty} role="status">
              {t(history.length > 1 ? 'flow_control.trend_no_matches' : hasHistory ? 'flow_control.trend_collecting' : 'flow_control.trend_empty')}
            </p>
          )}
        </div>
        {!compact && picker}
      </div>
      {hasHistory && (!view || compact) && (
        <div className={styles.legend}>
          {compact && view && <CompactPicker count={view.visible.length}>{picker}</CompactPicker>}
          {lines.map(line => (
            <span key={line.id} data-series-label={line.label}>
              <LineMark line={line} />{line.label} <strong>{line.values[line.values.length - 1] ?? '—'}</strong>
            </span>
          ))}
        </div>
      )}
      {hasHistory && (
        <Collapsible label={t('flow_control.trend_readings')}>
          <div className={styles.readings}>
            <table>
              <thead><tr><th>{t('flow_control.sampled')}</th>{lines.map(({ id, label }) => <th key={id}>{label}</th>)}</tr></thead>
              <tbody>{history.map((point, index) => (
                <tr key={point.sampledAt}>
                  <th scope="row">{clock.format(point.sampledAt)}</th>
                  {lines.map(({ id, values }) => <td key={id}>{values[index] ?? '—'}</td>)}
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Collapsible>
      )}
      <Modal open={helpOpen} onClose={() => setHelpOpen(false)} title={t('analytics.scope_details')}>
        <div className={styles.help}>
          <p>{t('flow_control.trend_scope')}</p>
          {supported && <p>{t('flow_control.trend_keep_samples')}</p>}
          {view && <>
            <p>{t(`flow_control.trend_${activeMetric}_scope`)}</p>
            <p>{t('flow_control.trend_line_limit', { count: MAX_FLOW_LINES })}</p>
          </>}
        </div>
      </Modal>
    </section>
  );
}
