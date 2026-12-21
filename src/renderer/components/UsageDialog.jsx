import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, X } from 'lucide-react';
import { nextFocusIndex } from '../lib/dialogFocus.js';
import {
  formatDayShort,
  formatPercent,
  formatTokens,
  formatUsd,
  sortUsageModels,
  usageShareSegments,
} from '../lib/usageFormat.js';
import { IconButton } from './IconButton.jsx';
import { UsageChart } from './UsageChart.jsx';

const PERIOD_OPTIONS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
];
const METRIC_OPTIONS = [
  { value: 'cost', label: 'Cost' },
  { value: 'tokens', label: 'Tokens' },
];
const BREAKDOWN_OPTIONS = [
  { value: 'model', label: 'Model' },
  { value: 'day', label: 'Day' },
];
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const defaultLoadSummary = (input) => window.golem.usage.summary(input);

function Segmented({ label, options, value, onChange, disabled = false }) {
  return (
    <div className="usage-segmented" role="group" aria-label={label}>
      {options.map((option) => {
        const optionValue = option.value ?? option.days;
        return (
          <button
            key={optionValue}
            type="button"
            className="usage-segment"
            aria-pressed={value === optionValue}
            disabled={disabled}
            onClick={() => onChange(optionValue)}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function BreadcrumbTitle() {
  return (
    <div className="usage-title">
      <span className="usage-title-separator" aria-hidden="true">
        /
      </span>
      <h2 id="usage-title">Usage</h2>
    </div>
  );
}

export function UsageDialog({ onClose, returnFocusRef, loadSummary = defaultLoadSummary }) {
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState('cost');
  const [breakdown, setBreakdown] = useState('model');
  const [attempt, setAttempt] = useState(0);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const panel = useRef(null);
  const opener = useRef(null);
  const backdropPress = useRef(false);
  const requestId = useRef(0);

  useEffect(() => {
    const root = document.getElementById('root');
    opener.current =
      returnFocusRef?.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    if (root) root.inert = true;
    panel.current?.focus();
    return () => {
      if (root) root.inert = false;
      opener.current?.focus?.();
    };
  }, [returnFocusRef]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = [...(panel.current?.querySelectorAll(FOCUSABLE) ?? [])].filter(
        (element) => element.getClientRects().length > 0,
      );
      if (!elements.length) {
        event.preventDefault();
        panel.current?.focus();
        return;
      }
      const next = nextFocusIndex(elements.length, elements.indexOf(document.activeElement), event.shiftKey);
      event.preventDefault();
      elements[next]?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    const id = ++requestId.current;
    loadSummary({ days })
      .then((value) => {
        if (cancelled || id !== requestId.current) return;
        setSummary(value);
        setError('');
      })
      .catch(() => {
        if (cancelled || id !== requestId.current) return;
        setError('Could not read OpenCode usage.');
      })
      .finally(() => {
        if (cancelled || id !== requestId.current) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [days, attempt, loadSummary]);

  useEffect(
    () => () => {
      requestId.current += 1;
    },
    [],
  );

  const selectDays = (nextDays) => {
    if (nextDays === days) return;
    setDays(nextDays);
    setLoading(true);
    setError('');
  };

  const refresh = () => {
    if (refreshing) return;
    const id = ++requestId.current;
    setRefreshing(true);
    setError('');
    loadSummary({ days, refresh: true })
      .then((value) => {
        if (id !== requestId.current) return;
        setSummary(value);
      })
      .catch(() => {
        if (id !== requestId.current) return;
        setError('Could not read OpenCode usage.');
      })
      .finally(() => {
        if (id !== requestId.current) return;
        setRefreshing(false);
        setLoading(false);
      });
  };

  const retry = () => {
    setError('');
    if (summary) {
      refresh();
      return;
    }
    setLoading(true);
    setAttempt((value) => value + 1);
  };

  let body;
  if (error && !summary) {
    body = (
      <div className="usage-state" role="alert">
        <h3>Could not read OpenCode usage</h3>
        <p>{error}</p>
        <button type="button" className="usage-retry" onClick={retry}>
          Retry
        </button>
      </div>
    );
  } else if (loading && !summary) {
    body = (
      <div className="usage-state" role="status">
        <p>Reading OpenCode usage…</p>
      </div>
    );
  } else if (!summary) {
    body = (
      <div className="usage-state">
        <p>No OpenCode usage found</p>
      </div>
    );
  } else if (summary.missing && summary.records === 0) {
    body = (
      <div className="usage-state">
        <h3>No OpenCode usage found</h3>
        <p>Usage appears after OpenCode records an assistant reply in this profile.</p>
      </div>
    );
  } else if (summary.records === 0) {
    body = (
      <div className="usage-state">
        <h3>No OpenCode usage in this period</h3>
        <p>Try a longer period or refresh.</p>
      </div>
    );
  } else {
    const totalTokens = summary.totals.totalTokens;
    const formattedTotal = metric === 'cost' ? formatUsd(summary.costUsd) : formatTokens(totalTokens);
    const sortedModels = sortUsageModels(summary.models, metric);
    const peak = sortedModels.reduce(
      (value, model) => Math.max(value, metric === 'tokens' ? model.totalTokens : model.costUsd),
      0,
    );
    const shareSegments = usageShareSegments(summary.totals).filter((segment) => segment.value > 0);
    const shareTotal = shareSegments.reduce((value, segment) => value + segment.value, 0);
    const totals = [
      { label: 'Processed tokens', value: formatTokens(totalTokens) },
      { label: 'Cached input', value: formatTokens(summary.totals.cachedInputTokens) },
      { label: 'Uncached input', value: formatTokens(summary.totals.uncachedInputTokens) },
      { label: 'Output', value: formatTokens(summary.totals.outputTokens) },
      {
        label: 'Cache savings',
        value: summary.cacheSavingsUsd === null ? 'Unavailable' : formatUsd(summary.cacheSavingsUsd),
      },
    ];
    const dayRows = [...summary.daily].reverse();
    body = (
      <div className="usage-content">
        <section className="usage-overview">
          <div className="usage-hero">
            <p className="usage-figure">{formattedTotal}</p>
            <p className="usage-sub">
              {summary.records} {summary.records === 1 ? 'record' : 'records'} · {summary.sessions}{' '}
              {summary.sessions === 1 ? 'session' : 'sessions'}
              {metric === 'cost' ? ' · API estimate' : ''}
            </p>
            {metric === 'cost' && summary.unpricedTokens > 0 ? (
              <p className="usage-note">{formatTokens(summary.unpricedTokens)} tokens unpriced</p>
            ) : null}
            <div className="usage-provider">
              <span className="usage-provider-name">
                <span className="usage-provider-dot" aria-hidden="true" />
                OpenCode
              </span>
              <strong className="usage-provider-total">{formattedTotal}</strong>
            </div>
            <p className="usage-provider-share">
              {metric === 'cost'
                ? `100% of cost · ${formatTokens(totalTokens)} tokens`
                : `100% of tokens · ${formatUsd(summary.costUsd)}`}
            </p>
          </div>
          <div className="usage-chart-section">
            <h3 className="usage-section-title">{metric === 'cost' ? 'Daily cost' : 'Daily processed tokens'}</h3>
            <UsageChart daily={summary.daily} metric={metric} />
          </div>
        </section>

        <section className="usage-section">
          <h3 className="usage-section-title">Totals</h3>
          <dl className="usage-totals">
            {totals.map((entry) => (
              <div key={entry.label} className="usage-total">
                <dt>{entry.label}</dt>
                <dd>{entry.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        {shareTotal > 0 ? (
          <section className="usage-section">
            <h3 className="usage-section-title">Tokens by type</h3>
            <div className="usage-share" aria-hidden="true">
              {shareSegments.map((segment) => (
                <span
                  key={segment.key}
                  className="usage-share-piece"
                  style={{
                    flex: `${(segment.value / shareTotal) * 100} 1 0`,
                    backgroundColor: segment.color,
                  }}
                />
              ))}
            </div>
            <ul className="usage-share-legend" aria-label="Tokens by type">
              {shareSegments.map((segment) => (
                <li key={segment.key}>
                  <span className="usage-share-swatch" style={{ backgroundColor: segment.color }} aria-hidden="true" />
                  <span className="usage-share-label">{segment.label}</span>
                  <span className="usage-share-value">{formatTokens(segment.value)}</span>
                  <span className="usage-share-pct">{formatPercent(segment.value / shareTotal)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="usage-section">
          <div className="usage-breakdown-head">
            <h3 className="usage-section-title">Breakdown</h3>
            <Segmented label="Usage breakdown" options={BREAKDOWN_OPTIONS} value={breakdown} onChange={setBreakdown} />
          </div>
          {breakdown === 'model' ? (
            <div className="usage-table-wrap">
              <table className="usage-table">
                <thead>
                  <tr>
                    <th className="usage-col-index" scope="col">
                      #
                    </th>
                    <th scope="col">Model</th>
                    <th scope="col">Cost</th>
                    <th className="usage-col-share" scope="col">
                      Share
                    </th>
                    <th scope="col">Tokens</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedModels.length === 0 ? (
                    <tr>
                      <td className="usage-table-empty" colSpan={5}>
                        No activity in this period.
                      </td>
                    </tr>
                  ) : (
                    sortedModels.map((model, index) => {
                      const value = metric === 'tokens' ? model.totalTokens : model.costUsd;
                      const barWidth = peak > 0 && value > 0 ? Math.max(0.5, (value / peak) * 100) : 0;
                      const share =
                        metric === 'tokens'
                          ? formatPercent(model.tokenShare)
                          : model.costUnknown
                            ? '—'
                            : formatPercent(model.costShare);
                      return (
                        <tr key={model.model}>
                          <td className="usage-col-index">{index + 1}</td>
                          <td className="usage-col-model">
                            <span className="usage-model-name">{model.model}</span>
                            {barWidth > 0 ? (
                              <span className="usage-row-bar" aria-hidden="true">
                                <span style={{ width: `${barWidth}%` }} />
                              </span>
                            ) : null}
                          </td>
                          <td className="usage-col-number">
                            {model.costUnknown ? 'Unpriced' : formatUsd(model.costUsd)}
                          </td>
                          <td className="usage-col-number usage-col-share">{share}</td>
                          <td className="usage-col-number">{formatTokens(model.totalTokens)}</td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="usage-table-wrap">
              <table className="usage-table">
                <thead>
                  <tr>
                    <th scope="col">Day</th>
                    <th scope="col">Cost</th>
                    <th scope="col">Tokens</th>
                  </tr>
                </thead>
                <tbody>
                  {dayRows.length === 0 ? (
                    <tr>
                      <td className="usage-table-empty" colSpan={3}>
                        No activity in this period.
                      </td>
                    </tr>
                  ) : (
                    dayRows.map((day) => (
                      <tr key={day.day}>
                        <td>{formatDayShort(day.day)}</td>
                        <td className="usage-col-number">{formatUsd(day.costUsd)}</td>
                        <td className="usage-col-number">{formatTokens(day.totalTokens)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    );
  }

  return createPortal(
    <div
      className="settings-viewport usage-viewport"
      onPointerDown={(event) => {
        backdropPress.current = event.target === event.currentTarget;
      }}
      onPointerUp={(event) => {
        if (event.target !== event.currentTarget) backdropPress.current = false;
      }}
      onClick={(event) => {
        if (backdropPress.current && event.target === event.currentTarget) onClose();
        backdropPress.current = false;
      }}
    >
      <div
        ref={panel}
        className="usage-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="usage-title"
        tabIndex={-1}
      >
        <header className="usage-header">
          <BreadcrumbTitle />
          <div className="usage-controls">
            <Segmented
              label="Usage period"
              options={PERIOD_OPTIONS}
              value={days}
              onChange={selectDays}
              disabled={loading && !summary}
            />
            <Segmented label="Usage metric" options={METRIC_OPTIONS} value={metric} onChange={setMetric} />
            <IconButton
              label={refreshing ? 'Refreshing usage' : 'Refresh usage'}
              className="usage-refresh"
              disabled={refreshing || (loading && !summary)}
              onClick={refresh}
            >
              <RefreshCw size={15} className={refreshing ? 'usage-spin' : ''} aria-hidden="true" />
            </IconButton>
            <IconButton label="Close usage" className="usage-close" onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </IconButton>
          </div>
        </header>
        <div className="usage-scroll" aria-busy={loading || refreshing}>
          {error && summary ? (
            <div className="usage-error" role="alert">
              <span>{error}</span>
              <button type="button" className="usage-retry" onClick={retry}>
                Retry
              </button>
            </div>
          ) : null}
          {summary?.error ? (
            <p className="usage-warning" role="status">
              Some OpenCode usage could not be read.
            </p>
          ) : null}
          {body}
        </div>
      </div>
    </div>,
    document.body,
  );
}
