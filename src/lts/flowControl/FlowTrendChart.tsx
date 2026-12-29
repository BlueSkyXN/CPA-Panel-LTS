import { Chart, LinearScale, LineElement, PointElement, Tooltip, type ChartOptions, type Plugin } from 'chart.js';
import { Line } from 'react-chartjs-2';
import { useTranslation } from 'react-i18next';
import { getChartThemeColors } from '@/utils/usage/chartConfig';
import { flowChartPoints } from './grouping';
import type { FlowPoint } from './history';

Chart.register(LinearScale, LineElement, PointElement, Tooltip);

export type TrendLine = {
  id: string;
  label: string;
  values: Array<number | null>;
  color: string;
  stroke: 'solid' | 'dashed' | 'dotted';
};

const dashes = { solid: [], dashed: [7, 4], dotted: [2, 3] };

const timeGuide: Plugin<'line'> = {
  id: 'flowTimeGuide',
  beforeDatasetsDraw(chart) {
    const active = chart.getActiveElements()[0];
    if (!active) return;
    const { ctx, chartArea } = chart;
    const { x } = active.element;
    ctx.save();
    ctx.strokeStyle = getChartThemeColors().tickColor;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(x, chartArea.top);
    ctx.lineTo(x, chartArea.bottom);
    ctx.stroke();
    ctx.restore();
  },
};

type Props = {
  history: FlowPoint[];
  lines: TrendLine[];
  formatTime: (ms: number) => string;
};

export function FlowTrendChart({ history, lines, formatTime }: Props) {
  const { t } = useTranslation();
  const theme = getChartThemeColors();
  const first = history[0].sampledAt;
  const span = history[history.length - 1].sampledAt - first;
  const datasets = lines.map(({ id, label, values, color, stroke }) => {
    const data = flowChartPoints(history, values);
    return {
      id, label, data,
      borderColor: color,
      backgroundColor: color,
      borderDash: dashes[stroke],
      borderWidth: 2,
      clip: 6,
      spanGaps: false,
      // Isolated samples must remain visible on either side of a gap.
      pointRadius: data.map((_, i) =>
        data.length <= 12 || data[i - 1]?.y == null || data[i + 1]?.y == null ? 3 : 0
      ),
      pointHoverRadius: 4,
      pointBorderWidth: 1.5,
    };
  });
  const options: ChartOptions<'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    parsing: false,
    interaction: { mode: 'index', axis: 'x', intersect: false },
    scales: {
      x: {
        type: 'linear', min: 0, max: span,
        grid: { display: false },
        border: { color: theme.axisBorderColor },
        // Label real sample times, spaced by elapsed time rather than sample index.
        afterBuildTicks(axis) {
          const limit = Math.max(2, Math.min(9, Math.floor(axis.width / (span < 6000 ? 110 : 86))));
          const step = span / limit;
          const ticks = [{ value: 0 }];
          for (const point of history) {
            const value = point.sampledAt - first;
            if (value - ticks[ticks.length - 1].value >= step && span - value >= step) ticks.push({ value });
          }
          ticks.push({ value: span });
          axis.ticks = ticks;
        },
        ticks: {
          color: theme.tickColor, maxRotation: 0, padding: 8, font: { size: 11 },
          callback: value => formatTime(first + Number(value)),
        },
      },
      y: {
        beginAtZero: true, suggestedMax: 1,
        grid: { color: theme.gridColor, drawTicks: false },
        border: { display: false, dash: [4, 4] },
        ticks: { precision: 0, maxTicksLimit: 6, color: theme.tickColor, padding: 8, font: { size: 11 } },
      },
    },
    plugins: {
      legend: { display: false },
      tooltip: {
        padding: 10, boxWidth: 10, boxHeight: 10, boxPadding: 4,
        callbacks: {
          title: items => items[0]?.parsed.x != null ? formatTime(first + items[0].parsed.x) : '',
          label: item => {
            const name = item.dataset.label ?? '';
            const limit = item.chart.width < 480 ? 22 : 50;
            return `${name.length > limit ? name.slice(0, limit - 1) + '…' : name}: ${item.formattedValue}`;
          },
        },
      },
    },
  };
  return (
    <Line
      data={{ datasets }}
      datasetIdKey="id"
      options={options}
      plugins={[timeGuide]}
      aria-label={t('flow_control.trend_title')}
      role="img"
    />
  );
}
