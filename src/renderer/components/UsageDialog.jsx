import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, X } from 'lucide-react';
import { nextFocusIndex } from '../lib/dialogFocus.js';
import {
  formatDayShort,
  formatLimitReset,
  formatPercent,
  formatTokens,
  formatUsd,
  limitPaceRemainingPercent,
  limitRemainingPercent,
  limitSections,
  sortUsageModels,
  usageShareSegments,
} from '../lib/usageFormat.js';
import { formatTime } from '../lib/format.js';
import { CodexLogo } from './icons/CodexLogo.jsx';
import { IconButton } from './IconButton.jsx';
import { OpenCodeLogo } from './icons/OpenCodeLogo.jsx';
import { UsageChart } from './UsageChart.jsx';

function providerDisplayName(provider) {
  if (provider === 'codex') return 'Codex';
  if (provider === 'opencode') return 'OpenCode';
  return provider;
}

const PERIOD_OPTIONS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
];
const METRIC_OPTIONS = [
  { value: 'cost', label: 'Cost' },
  { value: 'tokens', label: 'Tokens' },
  { value: 'limits', label: 'Limits' },
];
const BREAKDOWN_OPTIONS = [
  { value: 'model', label: 'Model' },
  { value: 'day', label: 'Day' },
];
const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const defaultLoadSummary = (input) => window.golem.usage.summary(input);
const defaultLoadLimits = (input) => window.golem.usage.limits(input);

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

function LimitWindows({ section, now }) {
  const windows = section.windows;
  if (windows.length === 0) {
    return (
      <div className="usage-state">
        <p>No {section.displayName} limits reported.</p>
      </div>
    );
  }
  return (
    <div className="usage-limits-list">
      {windows.map((window) => {
        const remaining = limitRemainingPercent(window);
        const used = 100 - remaining;
        const pace = limitPaceRemainingPercent(window, now);
        const reset = formatLimitReset(window, now);
        const at = `clamp(3px, ${pace ?? 0}%, calc(100% - 3px))`;
        const paceGap =
          pace === null
            ? undefined
            : {
                clipPath: `polygon(-1px -1px, calc(${at} - 3px) -1px, calc(${at} - 3px) calc(100% + 1px), calc(${at} + 3px) calc(100% + 1px), calc(${at} + 3px) -1px, calc(100% + 1px) -1px, calc(100% + 1px) calc(100% + 1px), -1px calc(100% + 1px))`,
              };
        return (
          <div key={window.id} className="usage-limit">
            <div className="usage-limit-summary">
              <span className="usage-limit-label">{window.label}</span>
              <span className="usage-limit-value">
                <strong>{remaining}%</strong> left
              </span>
            </div>
            <div className="usage-limit-meter">
              <div
                className="usage-limit-track"
                role="img"
                aria-label={`${window.label}: ${remaining}% left, ${used}% used${reset ? `, ${reset}` : ''}`}
              >
                <div className="usage-limit-track-clip" style={paceGap}>
                  <span className="usage-limit-rail" />
                  <span className="usage-limit-fill" style={{ width: `${remaining}%` }} />
                </div>
                {pace !== null ? (
                  <span className="usage-limit-pace" style={{ left: `${pace}%` }} title={`Even pace: ${pace}% left`} />
                ) : null}
              </div>
              <div className="usage-limit-meta">
                <span>{used}% used</span>
                <span>{reset}</span>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

function LimitSection({ section, now, onRetry }) {
  const unavailable = section.unavailable;
  const checkedAt =
    section.checkedAt !== null && Number.isFinite(Date.parse(section.checkedAt)) ? section.checkedAt : null;
  let body;
  if (unavailable) {
    const unsupported = unavailable.reason === 'unsupported';
    const message =
      typeof unavailable.message === 'string' && unavailable.message.length > 0
        ? unavailable.message
        : unsupported
          ? `${section.displayName} limits are unavailable.`
          : `Could not read ${section.displayName} limits.`;
    body = (
      <div className="usage-state" role={unsupported ? undefined : 'alert'}>
        <h3>
          {unsupported ? `${section.displayName} limits unavailable` : `Could not read ${section.displayName} limits`}
        </h3>
        <p>{message}</p>
        {!unsupported ? (
          <button type="button" className="usage-retry" onClick={onRetry}>
            Retry
          </button>
        ) : null}
      </div>
    );
  } else {
    const credits = section.resetCredits?.availableCount;
    body = (
      <>
        <LimitWindows section={section} now={now} />
        {typeof credits === 'number' && credits > 0 ? (
          <p className="usage-note">
            {credits} reset credit{credits === 1 ? '' : 's'} available
          </p>
        ) : null}
      </>
    );
  }
  return (
    <section className="usage-section">
      <div className="usage-limits-head">
        <h3 className="usage-section-title usage-limits-title">
          {section.id === 'codex' ? <CodexLogo size={16} /> : <OpenCodeLogo size={16} />}
          {section.displayName}
        </h3>
        {checkedAt !== null ? (
          <span className="usage-limits-checked">Checked {formatTime(new Date(checkedAt))}</span>
        ) : null}
      </div>
      {body}
    </section>
  );
}

export function UsageDialog({
  onClose,
  returnFocusRef,
  loadSummary = defaultLoadSummary,
  loadLimits = defaultLoadLimits,
}) {
  const [days, setDays] = useState(30);
  const [metric, setMetric] = useState('limits');
  const [breakdown, setBreakdown] = useState('model');
  const [attempt, setAttempt] = useState(0);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [limits, setLimits] = useState(null);
  const [limitsError, setLimitsError] = useState('');
  const [limitsRefreshing, setLimitsRefreshing] = useState(false);
  const [limitsAttempt, setLimitsAttempt] = useState(0);
  const [limitsNow, setLimitsNow] = useState(() => Date.now());
  const panel = useRef(null);
  const opener = useRef(null);
  const backdropPress = useRef(false);
  const requestId = useRef(0);
  const limitsRequestId = useRef(0);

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
    if (metric === 'limits') return undefined;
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
        setError('Could not read usage.');
      })
      .finally(() => {
        if (cancelled || id !== requestId.current) return;
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [metric, days, attempt, loadSummary]);

  useEffect(
    () => () => {
      requestId.current += 1;
      limitsRequestId.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (metric !== 'limits') return undefined;
    let cancelled = false;
    const id = ++limitsRequestId.current;
    loadLimits({})
      .then((value) => {
        if (cancelled || id !== limitsRequestId.current) return;
        setLimits(value);
        setLimitsNow(Date.now());
        setLimitsError('');
      })
      .catch(() => {
        if (cancelled || id !== limitsRequestId.current) return;
        setLimitsError('Could not read usage limits.');
      });
    return () => {
      cancelled = true;
    };
  }, [metric, limitsAttempt, loadLimits]);

  const selectDays = (nextDays) => {
    if (nextDays === days) return;
    setDays(nextDays);
    setLoading(true);
    setError('');
  };

  const selectMetric = (nextMetric) => {
    if (nextMetric === metric) return;
    setMetric(nextMetric);
    if (nextMetric === 'limits') setLimitsError('');
  };

  const refresh = () => {
    if (metric === 'limits') {
      if (limitsRefreshing) return;
      const id = ++limitsRequestId.current;
      setLimitsRefreshing(true);
      setLimitsError('');
      loadLimits({ refresh: true })
        .then((value) => {
          if (id !== limitsRequestId.current) return;
          setLimits(value);
          setLimitsNow(Date.now());
        })
        .catch(() => {
          if (id !== limitsRequestId.current) return;
          setLimitsError('Could not read usage limits.');
        })
        .finally(() => {
          if (id !== limitsRequestId.current) return;
          setLimitsRefreshing(false);
        });
      return;
    }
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
        setError('Could not read usage.');
      })
      .finally(() => {
        if (id !== requestId.current) return;
        setRefreshing(false);
        setLoading(false);
      });
  };

  const retry = () => {
    if (metric === 'limits') {
      setLimitsError('');
      if (limits) {
        refresh();
      } else {
        setLimitsAttempt((value) => value + 1);
      }
      return;
    }
    setError('');
    if (summary) {
      refresh();
      return;
    }
    setLoading(true);
    setAttempt((value) => value + 1);
  };

  const showingLimits = metric === 'limits';
  let body;
  if (showingLimits) {
    if (limitsError && !limits) {
      body = (
        <div className="usage-state" role="alert">
          <h3>Could not read usage limits</h3>
          <p>{limitsError}</p>
          <button type="button" className="usage-retry" onClick={retry}>
            Retry
          </button>
        </div>
      );
    } else if (!limits) {
      body = (
        <div className="usage-state" role="status">
          <p>Reading usage limits…</p>
        </div>
      );
    } else {
      const sections = limitSections(limits);
      body =
        sections.length === 0 ? (
          <div className="usage-state">
            <p>No usage limits reported.</p>
          </div>
        ) : (
          <div className="usage-content usage-limits-content">
            {sections.map((section) => (
              <LimitSection key={section.id} section={section} now={limitsNow} onRetry={retry} />
            ))}
          </div>
        );
    }
  } else if (error && !summary) {
    body = (
      <div className="usage-state" role="alert">
        <h3>Could not read usage</h3>
        <p>{error}</p>
        <button type="button" className="usage-retry" onClick={retry}>
          Retry
        </button>
      </div>
    );
  } else if (loading && !summary) {
    body = (
      <div className="usage-state" role="status">
        <p>Reading usage…</p>
      </div>
    );
  } else if (!summary) {
    body = (
      <div className="usage-state">
        <p>No usage found</p>
      </div>
    );
  } else if (summary.missing && summary.records === 0) {
    body = (
      <div className="usage-state">
        <h3>No usage found</h3>
        <p>Usage appears after OpenCode or Codex records an assistant reply in this profile.</p>
      </div>
    );
  } else if (summary.records === 0) {
    body = (
      <div className="usage-state">
        <h3>No usage in this period</h3>
        <p>Try a longer period or refresh.</p>
      </div>
    );
  } else {
    const totalTokens = summary.totals.totalTokens;
    const costTotal = summary.records === summary.unpricedRecords ? 'Unpriced' : formatUsd(summary.costUsd);
    const formattedTotal = metric === 'cost' ? costTotal : formatTokens(totalTokens);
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
            {summary.providers.map((provider) => {
              const hasPrice = provider.records > provider.unpricedRecords;
              const cost = hasPrice ? formatUsd(provider.costUsd) : 'Unpriced';
              const tokens = formatTokens(provider.totalTokens);
              const costShare =
                summary.costUsd > 0 && hasPrice
                  ? ` · ${formatPercent(provider.costUsd / summary.costUsd)} of priced cost`
                  : '';
              return (
                <div key={provider.provider}>
                  <div className="usage-provider">
                    <span className="usage-provider-name">
                      <span className="usage-provider-dot" aria-hidden="true" />
                      {providerDisplayName(provider.provider)}
                    </span>
                    <strong className="usage-provider-total">{metric === 'cost' ? cost : tokens}</strong>
                  </div>
                  <p className="usage-provider-share">
                    {metric === 'cost'
                      ? `${tokens} tokens${costShare}`
                      : `${formatPercent(totalTokens > 0 ? provider.totalTokens / totalTokens : 0)} of tokens · ${cost}`}
                  </p>
                </div>
              );
            })}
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
                        <tr key={JSON.stringify([model.provider, model.model])}>
                          <td className="usage-col-index">{index + 1}</td>
                          <td className="usage-col-model">
                            <span className="usage-model-name">{model.model}</span>
                            <span className="usage-note">{providerDisplayName(model.provider)}</span>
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
            {showingLimits ? null : (
              <Segmented
                label="Usage period"
                options={PERIOD_OPTIONS}
                value={days}
                onChange={selectDays}
                disabled={loading && !summary}
              />
            )}
            <Segmented label="Usage metric" options={METRIC_OPTIONS} value={metric} onChange={selectMetric} />
            <IconButton
              label={
                showingLimits
                  ? limitsRefreshing
                    ? 'Refreshing limits'
                    : 'Refresh limits'
                  : refreshing
                    ? 'Refreshing usage'
                    : 'Refresh usage'
              }
              className="usage-refresh"
              disabled={showingLimits ? limitsRefreshing : refreshing || (loading && !summary)}
              onClick={refresh}
            >
              <RefreshCw
                size={15}
                className={(showingLimits ? limitsRefreshing : refreshing) ? 'usage-spin' : ''}
                aria-hidden="true"
              />
            </IconButton>
            <IconButton label="Close usage" className="usage-close" onClick={onClose}>
              <X size={16} aria-hidden="true" />
            </IconButton>
          </div>
        </header>
        <div className="usage-scroll" aria-busy={showingLimits ? limitsRefreshing : loading || refreshing}>
          {(error && summary) || (limitsError && limits) ? (
            <div className="usage-error" role="alert">
              <span>{showingLimits ? limitsError : error}</span>
              <button type="button" className="usage-retry" onClick={retry}>
                Retry
              </button>
            </div>
          ) : null}
          {!showingLimits && summary?.error ? (
            <p className="usage-warning" role="status">
              Some usage could not be read.
            </p>
          ) : null}
          {body}
        </div>
      </div>
    </div>,
    document.body,
  );
}
