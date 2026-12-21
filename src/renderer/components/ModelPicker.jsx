import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Search } from 'lucide-react';

export function modelKey(model) {
  return JSON.stringify([model.providerID, model.id]);
}

// OpenCode Go and OpenCode are the same provider surface for picking.
const PROVIDER_ALIASES = { 'opencode-go': 'opencode' };
const PROVIDER_LABELS = { opencode: 'OpenCode' };
const providerGroup = (providerID) => PROVIDER_ALIASES[providerID] ?? providerID;

const EFFORT_LABELS = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
};
const effortLabel = (id) => EFFORT_LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);

function groupProviders(models) {
  const groups = new Map();
  for (const model of models) {
    const key = providerGroup(model.providerID);
    let group = groups.get(key);
    if (!group) {
      group = { key, label: PROVIDER_LABELS[key] ?? model.providerName ?? key, models: [] };
      groups.set(key, group);
    }
    group.models.push(model);
  }
  return [...groups.values()];
}

const normalize = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

function tokenScore(field, token) {
  const index = field.indexOf(token);
  if (index === -1) {
    if (token.length < 3) return null;
    let matched = 0;
    for (const char of field) if (char === token[matched]) matched++;
    return matched === token.length ? 8 : null;
  }
  if (field === token) return 0;
  if (index === 0) return 1;
  return /[^a-z0-9]/.test(field[index - 1]) ? 2 : 3;
}

function scoreModel(model, groupLabel, tokens) {
  const fields = [
    [normalize(model.name), 0],
    [normalize(model.id), 20],
    [normalize(groupLabel), 40],
    [normalize(model.providerID), 60],
  ];
  let score = 0;
  for (const token of tokens) {
    let best = Infinity;
    for (const [field, base] of fields) {
      if (base >= best) break;
      const quality = tokenScore(field, token);
      if (quality !== null) best = Math.min(best, base + quality);
    }
    if (best === Infinity) return null;
    score += best;
  }
  if (tokens.join(' ') === normalize(model.name).replace(/\s+/g, ' ').trim()) score -= 1000;
  return score;
}

function rankModels(models, query, labelFor) {
  const tokens = normalize(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return models;
  return models
    .map((model, order) => ({ model, order, score: scoreModel(model, labelFor(model), tokens) }))
    .filter((entry) => entry.score !== null)
    .sort((a, b) => a.score - b.score || a.order - b.order)
    .map((entry) => entry.model);
}

// The OpenCode mark, from the T3 Code icon set (dark-surface variant).
function OpenCodeIcon({ size = 20 }) {
  return (
    <svg width={size} height={size * 1.25} viewBox="0 0 32 40" aria-hidden="true">
      <path d="M24 32H8V16H24V32Z" fill="#4B4646" />
      <path d="M24 8H8V32H24V8ZM32 40H0V0H32V40Z" fill="#F1ECEC" />
    </svg>
  );
}

function providerInitials(label) {
  const words = label.split(/[\s\-_/]+/).filter(Boolean);
  return (
    words.length > 1
      ? words
          .slice(0, 2)
          .map((word) => word[0])
          .join('')
      : label.slice(0, 2)
  ).toUpperCase();
}

function ProviderIcon({ group, label, size = 20 }) {
  if (group === 'opencode') return <OpenCodeIcon size={size} />;
  return (
    <span className="provider-badge" style={{ width: size, height: size, fontSize: Math.max(8, size * 0.45) }}>
      {providerInitials(label)}
    </span>
  );
}

function moveBetweenRows(event) {
  const arrow = event.key === 'ArrowDown' || event.key === 'ArrowUp';
  if (
    !arrow &&
    (event.key.length !== 1 ||
      event.key.trim() === '' ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.nativeEvent.isComposing)
  )
    return;
  if (!event.currentTarget.contains(event.target)) return;
  const rows = [...event.currentTarget.querySelectorAll('[data-effort-row]:not(:disabled)')];
  const index = rows.findIndex((row) => row === event.currentTarget.ownerDocument.activeElement);
  const next = arrow
    ? rows[Math.min(rows.length - 1, Math.max(0, index + (event.key === 'ArrowDown' ? 1 : -1)))]
    : [...rows.slice(index + 1), ...rows.slice(0, index + 1)].find((row) =>
        row.dataset.effortLevel?.toLowerCase().startsWith(event.key.toLowerCase()),
      );
  if (!next || next === event.currentTarget.ownerDocument.activeElement) return;
  event.preventDefault();
  event.stopPropagation();
  next.focus();
  next.scrollIntoView({ block: 'nearest' });
}

function EffortRow({ label, isDefault, selected, tabStop, onPick, title }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      data-effort-row
      data-effort-level={label}
      tabIndex={tabStop ? 0 : -1}
      className="effort-row"
      title={title}
      onClick={onPick}
    >
      <span className="effort-name">{label}</span>
      {selected ? (
        <Check size={14} aria-hidden="true" />
      ) : isDefault ? (
        <span className="effort-tag">Default</span>
      ) : null}
    </button>
  );
}

export function ModelPicker({
  models,
  selected,
  variant,
  permission,
  permissions,
  onPick,
  onPermission,
  disabled,
  open: requestedOpen,
  onOpenChange: setOpen,
}) {
  const open = requestedOpen && !disabled;
  const [wasOpen, setWasOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [rail, setRail] = useState(null);
  const [indicatorTop, setIndicatorTop] = useState(null);
  const [bodyHeight, setBodyHeight] = useState(346);
  const anchor = useRef(null);
  const trigger = useRef(null);
  const search = useRef(null);
  const list = useRef(null);
  const railItems = useRef(null);
  const popover = useRef(null);
  const focusEffortPending = useRef(false);

  const groups = useMemo(() => groupProviders(models), [models]);
  const labelByGroup = useMemo(() => new Map(groups.map((group) => [group.key, group.label])), [groups]);
  const groupOf = (model) => providerGroup(model.providerID);
  const labelFor = (model) => labelByGroup.get(groupOf(model)) ?? model.providerName ?? groupOf(model);
  const selectedGroup = selected ? groupOf(selected) : groups[0]?.key;
  const railSelection = rail && groups.some((group) => group.key === rail) ? rail : selectedGroup;
  const isSearching = query.trim().length > 0;
  const showRail = !isSearching && groups.length > 0;

  const visible = useMemo(() => {
    if (isSearching) {
      return rankModels(
        models,
        query,
        (model) => labelByGroup.get(groupOf(model)) ?? model.providerName ?? groupOf(model),
      );
    }
    return groups.find((group) => group.key === railSelection)?.models ?? [];
  }, [models, groups, labelByGroup, query, isSearching, railSelection]);

  const selectedIndex = visible.findIndex((model) => selected && modelKey(model) === modelKey(selected));
  if (open !== wasOpen) {
    setWasOpen(open);
    setQuery('');
    setRail(null);
    setActive(open ? Math.max(0, selectedIndex) : 0);
  }
  const highlight = Math.min(Math.max(active, 0), Math.max(visible.length - 1, 0));
  const effortRows = useMemo(() => {
    if (!selected?.variants.length) return [];
    return [
      { id: '', label: 'Default', isDefault: true },
      ...selected.variants.map((id) => ({ id, label: effortLabel(id) })),
    ];
  }, [selected]);
  const effortSelected = effortRows.findIndex((row) => row.id === (variant ?? ''));
  const permissionRows = permissions?.length ? permissions : [];
  const explicitPermission = permissionRows.findIndex((level) => level.id === permission);
  const defaultPermission = permissionRows.findIndex((level) => level.isDefault);
  const permissionSelected = explicitPermission !== -1 ? explicitPermission : Math.max(0, defaultPermission);

  useEffect(() => {
    if (!open) return;
    const dismiss = (event) => {
      if (!anchor.current?.contains(event.target) && !popover.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, [open, setOpen]);

  useEffect(() => {
    if (disabled) {
      focusEffortPending.current = false;
      if (requestedOpen) setOpen(false);
    }
  }, [disabled, requestedOpen, setOpen]);

  useEffect(() => {
    list.current?.querySelector('[data-highlight="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [highlight, open, isSearching, railSelection]);

  useLayoutEffect(() => {
    if (!open) return;
    const el = [...(railItems.current?.querySelectorAll('[data-rail-provider]') ?? [])].find(
      (node) => node.dataset.railProvider === railSelection,
    );
    if (!el) {
      setIndicatorTop(null);
      return;
    }
    setIndicatorTop(el.offsetTop + el.offsetHeight / 2 - 10);
  }, [open, railSelection, groups]);

  // The popover floats 42px above the trigger; shrink it to whatever space is above.
  useLayoutEffect(() => {
    if (!open) return;
    const measure = () => {
      const bottom = trigger.current?.getBoundingClientRect().bottom ?? 0;
      setBodyHeight(Math.max(200, Math.min(346, Math.floor(bottom - 50))));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  // Portaled to <body> with fixed positioning: the composer's backdrop-filter would
  // otherwise trap the popover's blur inside the composer instead of the page behind it.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const el = popover.current,
        host = anchor.current;
      if (!el || !host) return;
      const rect = host.getBoundingClientRect();
      el.style.bottom = window.innerHeight - rect.bottom + 42 + 'px';
      el.style.right = window.innerWidth - rect.right - 29 + 'px';
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  });

  useEffect(() => {
    if (focusEffortPending.current && open && selected) {
      focusEffortPending.current = false;
      focusEffort();
    }
  });

  function close() {
    focusEffortPending.current = false;
    setOpen(false);
    trigger.current?.focus();
  }

  function focusEffort() {
    const column = popover.current?.querySelector('[data-model-picker-effort]');
    const row =
      column?.querySelector('[data-effort-row][aria-checked="true"]:not(:disabled)') ??
      column?.querySelector('[data-effort-row]:not(:disabled)');
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest' });
    return Boolean(row);
  }

  function pickModel(model) {
    if (disabled || !model) return;
    const effort = model.variants.includes(variant) ? variant : '';
    if (selected && modelKey(model) !== modelKey(selected)) focusEffortPending.current = true;
    onPick(model, effort);
  }

  function pickVisible(index = highlight) {
    const model = visible[index];
    if (!model || disabled) return;
    pickModel(model);
    if (model.variants.length) focusEffortPending.current = true;
  }

  function focusRailButton() {
    const button =
      railItems.current?.querySelector('[aria-pressed="true"]:not(:disabled)') ??
      railItems.current?.querySelector('button:not(:disabled)');
    button?.focus();
    return Boolean(button);
  }

  function onSearchKeyDown(event) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) {
      event.stopPropagation();
      return;
    }
    if (['ArrowDown', 'ArrowUp'].includes(event.key) && visible.length) {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      setActive((highlight + step + visible.length) % visible.length);
    } else if (event.key === 'Home' || event.key === 'End') {
      if (!visible.length) return;
      event.preventDefault();
      setActive(event.key === 'Home' ? 0 : visible.length - 1);
    } else if (event.key === 'Enter' && visible[highlight]) {
      event.preventDefault();
      pickVisible(highlight);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (
      event.key === 'ArrowRight' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      event.currentTarget.selectionStart === query.length
    ) {
      event.preventDefault();
      event.stopPropagation();
      const highlighted = visible[highlight];
      if (highlighted && (!selected || modelKey(highlighted) !== modelKey(selected))) {
        pickModel(highlighted);
      } else {
        focusEffort();
      }
    } else if (
      event.key === 'ArrowLeft' &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey &&
      query.length === 0 &&
      !isSearching &&
      showRail
    ) {
      event.preventDefault();
      event.stopPropagation();
      focusRailButton();
    } else if (event.key === 'Tab' && event.shiftKey && showRail) {
      event.preventDefault();
      event.stopPropagation();
      focusRailButton();
    } else {
      event.stopPropagation();
    }
  }

  const effortSuffix = selected?.variants.length ? (variant ? effortLabel(variant) : 'Default') : null;

  return (
    <div
      className="model-picker"
      ref={anchor}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={trigger}
        className="picker-trigger"
        type="button"
        disabled={disabled || !models.length}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label="Choose model"
        onClick={() => {
          if (open) {
            // Docked pickers jump to the effort column instead of closing.
            focusEffortPending.current = true;
            requestAnimationFrame(() => {
              if (!focusEffort()) setOpen(false);
            });
            return;
          }
          setOpen(true);
        }}
      >
        {selected && <ProviderIcon group={groupOf(selected)} label={labelFor(selected)} size={16} />}
        <span className="picker-name">{selected?.name ?? 'Model'}</span>
        {effortSuffix && <span className="picker-variant">{effortSuffix}</span>}
      </button>
      {open &&
        createPortal(
          <div
            className="model-popover"
            ref={popover}
            role="dialog"
            aria-label="Choose model"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.stopPropagation();
                close();
              }
            }}
          >
            <div className="picker-body" style={{ height: bodyHeight }}>
              <div className="picker-content">
                {showRail && (
                  <div className="picker-rail" aria-label="Providers">
                    <div className="rail-scroll">
                      <div className="rail-items" ref={railItems}>
                        {indicatorTop !== null && <div className="rail-indicator" style={{ top: indicatorTop }} />}
                        {groups.map((group) => (
                          <button
                            key={group.key}
                            type="button"
                            className="rail-item"
                            data-rail-provider={group.key}
                            aria-pressed={railSelection === group.key}
                            aria-label={group.label}
                            title={group.label}
                            tabIndex={railSelection === group.key ? 0 : -1}
                            onClick={() => {
                              setRail(group.key);
                              setActive(0);
                              search.current?.focus();
                            }}
                            onKeyDown={(event) => {
                              if (event.key === 'ArrowRight') {
                                event.preventDefault();
                                search.current?.focus();
                              }
                            }}
                          >
                            <ProviderIcon group={group.key} label={group.label} size={20} />
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                <div className="picker-main">
                  <label className="model-search">
                    <div className="model-search-box">
                      <Search size={16} aria-hidden="true" />
                      <input
                        ref={search}
                        autoFocus
                        value={query}
                        placeholder="Search models…"
                        aria-label="Search models"
                        role="combobox"
                        aria-autocomplete="list"
                        aria-controls="model-options"
                        aria-expanded="true"
                        aria-activedescendant={visible[highlight] ? 'model-option-' + highlight : undefined}
                        onChange={(event) => {
                          setQuery(event.target.value);
                          setActive(0);
                        }}
                        onKeyDown={onSearchKeyDown}
                      />
                    </div>
                  </label>
                  <div className="model-list" id="model-options" role="listbox" ref={list}>
                    {visible.map((model, index) => {
                      const isSelected = selected ? modelKey(model) === modelKey(selected) : false;
                      return (
                        <div
                          className="model-row"
                          key={modelKey(model) + index}
                          role="option"
                          aria-selected={isSelected}
                          id={'model-option-' + index}
                          data-highlight={highlight === index}
                          onMouseMove={() => setActive(index)}
                          onClick={() => pickModel(model)}
                        >
                          <ProviderIcon group={groupOf(model)} label={labelFor(model)} size={16} />
                          <span className="model-name">{model.name}</span>
                          {isSelected && <Check size={14} aria-hidden="true" />}
                        </div>
                      );
                    })}
                    {!visible.length && <p className="model-empty">No models found</p>}
                  </div>
                </div>
              </div>
              <div
                className="picker-effort"
                data-model-picker-effort
                onKeyDownCapture={moveBetweenRows}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowLeft' && !event.altKey && !event.ctrlKey && !event.metaKey) {
                    event.preventDefault();
                    event.stopPropagation();
                    search.current?.focus();
                  }
                }}
              >
                <div className="effort-head-wrap">
                  <div className="effort-head">
                    <span className="effort-title">Effort</span>
                    <span className="effort-model">{selected?.name}</span>
                  </div>
                </div>
                <div className="effort-list" role="radiogroup" aria-label="Effort">
                  {effortRows.length ? (
                    effortRows.map((row, index) => (
                      <EffortRow
                        key={row.id || 'default'}
                        label={row.label}
                        isDefault={row.isDefault}
                        selected={index === effortSelected}
                        tabStop={index === (effortSelected >= 0 ? effortSelected : 0)}
                        onPick={() => {
                          if (!disabled && selected) onPick(selected, row.id);
                        }}
                      />
                    ))
                  ) : (
                    <p className="effort-empty">No effort levels</p>
                  )}
                </div>
                {permissionRows.length > 0 && (
                  <div className="picker-permissions">
                    <div className="effort-head-wrap">
                      <div className="effort-head">
                        <span className="effort-title">Permissions</span>
                      </div>
                    </div>
                    <div className="permission-list" role="radiogroup" aria-label="Permissions">
                      {permissionRows.map((level, index) => (
                        <EffortRow
                          key={level.id}
                          label={level.label}
                          title={level.hint}
                          isDefault={level.isDefault}
                          selected={index === permissionSelected}
                          tabStop={index === (permissionSelected >= 0 ? permissionSelected : 0)}
                          onPick={() => {
                            if (!disabled) onPermission?.(level.id);
                          }}
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
