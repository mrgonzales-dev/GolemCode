import { useState } from 'react';
import { formatDayShort, formatTokens, formatUsd, usageChartPath, usageChartPoints } from '../lib/usageFormat.js';

const CHART = { width: 960, height: 260, top: 8 };

export function UsageChart({ daily = [], metric = 'cost' }) {
  const [hoverIndex, setHoverIndex] = useState(null);
  const series = usageChartPoints(daily, metric, CHART);
  const path = usageChartPath(series.points, { width: CHART.width, height: CHART.height });
  const format = metric === 'tokens' ? formatTokens : formatUsd;
  const metricLabel = metric === 'tokens' ? 'tokens' : 'cost';
  if (!daily.length) return <p className="usage-chart-empty">No activity in this period.</p>;

  const ticks = series.max > 0 ? [series.max, series.max / 2, 0] : [0];
  const yFor = (value) => CHART.height - (series.max > 0 ? (value / series.max) * (CHART.height - CHART.top) : 0);
  const active = hoverIndex === null ? null : (series.points[hoverIndex] ?? null);
  const firstDay = daily[0]?.day;
  const middleDay = daily[Math.floor(daily.length / 2)]?.day;
  const lastDay = daily.at(-1)?.day;
  const onMove = (event) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    if (!bounds.width || series.points.length === 0) return;
    const fraction = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
    setHoverIndex(Math.min(series.points.length - 1, Math.round(fraction * (series.points.length - 1))));
  };

  return (
    <figure className="usage-chart">
      <div className="usage-chart-body">
        <div className="usage-chart-axis" aria-hidden="true">
          {ticks.map((tick, index) => (
            <span key={index} style={{ top: `${(yFor(tick) / CHART.height) * 100}%` }}>
              {tick === 0 ? '0' : format(tick)}
            </span>
          ))}
        </div>
        <div
          className="usage-chart-plot"
          role="img"
          aria-label={`Daily ${metricLabel} from ${formatDayShort(firstDay)} to ${formatDayShort(lastDay)}`}
          onMouseMove={onMove}
          onMouseLeave={() => setHoverIndex(null)}
        >
          <svg viewBox={`0 0 ${CHART.width} ${CHART.height}`} preserveAspectRatio="none" aria-hidden="true">
            {ticks.map((tick, index) => (
              <line
                key={index}
                x1="0"
                x2={CHART.width}
                y1={yFor(tick)}
                y2={yFor(tick)}
                className="usage-chart-grid"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {path.area ? <path d={path.area} className="usage-chart-area" /> : null}
            {path.line ? (
              <path
                d={path.line}
                className="usage-chart-line"
                fill="none"
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
            {active ? (
              <line
                x1={active.x}
                x2={active.x}
                y1={CHART.top}
                y2={CHART.height}
                className="usage-chart-cursor"
                strokeWidth="1"
                vectorEffect="non-scaling-stroke"
              />
            ) : null}
          </svg>
          {active ? (
            <div
              className={'usage-chart-tooltip' + (active.x > CHART.width * 0.7 ? ' align-right' : '')}
              style={{ left: `${(active.x / CHART.width) * 100}%` }}
              role="presentation"
            >
              <span>{formatDayShort(active.day)}</span>
              <strong>{format(active.value)}</strong>
            </div>
          ) : null}
        </div>
      </div>
      <div className="usage-chart-days" aria-hidden="true">
        <span>{firstDay ? formatDayShort(firstDay) : ''}</span>
        <span>{middleDay ? formatDayShort(middleDay) : ''}</span>
        <span>{lastDay ? formatDayShort(lastDay) : ''}</span>
      </div>
      <table className="usage-sr-only">
        <caption>Daily {metricLabel}</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">{metric === 'tokens' ? 'Tokens' : 'Cost'}</th>
          </tr>
        </thead>
        <tbody>
          {daily.map((entry) => (
            <tr key={entry.day}>
              <th scope="row">{formatDayShort(entry.day)}</th>
              <td>{format(metric === 'tokens' ? entry.totalTokens : entry.costUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
