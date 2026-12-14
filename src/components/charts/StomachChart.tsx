import { Chart, Filler, Legend, LinearScale, LineController, LineElement, PointElement, Tooltip, type ChartConfiguration, type Plugin } from 'chart.js';
import { useEffect, useRef } from 'react';
import { formatTime } from '../../lib/format';
import { useChartTheme, type Hue } from './theme';

Chart.register(LineController, LineElement, PointElement, LinearScale, Tooltip, Legend, Filler);

const H = 3_600_000;

/**
 * Stacked areas over time on a real time axis (Reports → Daily, "Milk in his stomach",
 * design doc §8a AE): one sample every few minutes, no dots, ticks every 3 hours, "Now" at the end.
 */
export default function StomachChart({ title, times, series, format, note, sleep = [] }: {
  title: string; times: number[]; format: (v: number) => string; note?: string;
  /** Sleep spans (ms), shaded behind the milk, full height. */
  sleep?: { from: number; to: number }[];
  series: { label: string; short: string; data: number[]; hue: Hue }[];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const theme = useChartTheme();

  useEffect(() => {
    if (!canvas.current || !times.length) return;
    const t0 = times[0], t1 = times[times.length - 1];
    const shade = (c: string) => c + (theme.dark ? '59' : '47');
    const clock = (v: number) => (v >= t1 - 60_000 ? 'Now' : formatTime(new Date(v)).replace(':00', '').replace(/\s?([AP])M$/i, (_, p: string) => p.toLowerCase()));
    const sleepShade: Plugin<'line'> = {
      id: 'sleepShade',
      beforeDatasetsDraw(chart) {
        const { ctx, chartArea: a, scales } = chart;
        ctx.save();
        ctx.fillStyle = theme.dark ? 'rgba(233,238,251,0.10)' : 'rgba(19,33,63,0.09)';
        for (const r of sleep) {
          const x1 = Math.max(a.left, scales.x.getPixelForValue(r.from)), x2 = Math.min(a.right, scales.x.getPixelForValue(r.to));
          if (x2 > x1) ctx.fillRect(x1, a.top, Math.max(1, x2 - x1), a.bottom - a.top);
        }
        ctx.restore();
      },
    };
    const config: ChartConfiguration<'line'> = {
      type: 'line',
      data: {
        datasets: series.map((s, i) => ({
          label: s.label, data: s.data.map((y, k) => ({ x: times[k], y })),
          borderColor: theme.hue[s.hue], backgroundColor: shade(theme.hue[s.hue]), borderWidth: 1.5,
          fill: i === 0 ? 'origin' : '-1', pointRadius: 0, pointHoverRadius: 3, tension: 0,
        })),
      },
      options: {
        responsive: true, maintainAspectRatio: false, ...(theme.dpr ? { devicePixelRatio: theme.dpr } : {}), animation: false,
        interaction: { mode: 'index', intersect: false },
        scales: {
          x: {
            type: 'linear', min: t0, max: t1, grid: { display: false }, border: { color: theme.grid },
            afterBuildTicks: (axis) => {
              // Whole local hours divisible by 3, plus "Now".
              const ticks: { value: number }[] = [];
              const d = new Date(t0); d.setMinutes(0, 0, 0);
              for (let v = d.getTime(); v < t1 - 1.5 * H; v += H) if (v >= t0 && new Date(v).getHours() % 3 === 0) ticks.push({ value: v });
              ticks.push({ value: t1 });
              axis.ticks = ticks;
            },
            ticks: { color: theme.muted, font: { size: 11 }, autoSkip: false, maxRotation: 0, callback: (v) => clock(Number(v)) },
          },
          y: { stacked: true, beginAtZero: true, border: { display: false }, grid: { color: theme.grid },
               ticks: { color: theme.muted, maxTicksLimit: 5, font: { size: 11 }, callback: (v) => format(Number(v)) } },
        },
        plugins: {
          legend: { display: series.length > 1, position: 'top', align: 'start', labels: { color: theme.text, boxWidth: 10, boxHeight: 10, font: { size: 12 } } },
          tooltip: {
            backgroundColor: theme.dark ? '#2a3550' : '#ffffff', titleColor: theme.text, bodyColor: theme.text,
            borderColor: theme.grid, borderWidth: 1, padding: 10, boxPadding: 4,
            callbacks: {
              title: (items) => (items[0] ? formatTime(new Date(Number(items[0].parsed.x))) : ''),
              label: (c) => ` ${c.dataset.label}: ${format(Number(c.parsed.y))}`,
              footer: (items) => (items.length > 1 ? `Total: ${format(items.reduce((a, c) => a + Number(c.parsed.y), 0))}` : ''),
            },
          },
        },
      },
      plugins: [sleepShade],
    };
    const chart = new Chart(canvas.current, config);
    return () => chart.destroy();
  }, [times, series, format, theme, sleep]);

  return (
    <figure className="chart-card">
      <figcaption className="chart-title">{title}</figcaption>
      {sleep.length > 0 && <div className="chart-legend-inline"><span><i className="band-swatch" />Asleep</span></div>}
      <div className="chart-box"><canvas ref={canvas} role="img" aria-label={title} /></div>
      {note && <div className="chart-note">{note}</div>}
    </figure>
  );
}
