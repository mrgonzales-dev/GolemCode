import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CornerUpRight, ExternalLink, Globe, Plus, RotateCw, X } from 'lucide-react';
import {
  BROWSER_MAX_TABS,
  browserPartition,
  clampBrowserWidth,
  normalizeBrowserTabTitle,
  normalizeBrowserUrl,
} from '../../shared/browser.js';
import { browserTabTitle, pickBrowserFavicon, resizeBrowserWidth, tabStatusDefaults } from '../lib/browserPanel.js';
import { BrowserTabView } from './BrowserTabView.jsx';

export function BrowserPanel({
  open,
  projectId,
  browser,
  onUpdate,
  onNewTab,
  onActivateTab,
  onCloseTab,
  onNavigateTab,
  onSetTabTitle,
  onOpenExternal,
  onClose,
}) {
  const partition = browserPartition(projectId);
  const tabs = Array.isArray(browser?.tabs) ? browser.tabs : [];
  const activeTabId = browser?.activeTabId;
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? tabs[0] ?? { id: '', url: '', title: '' };
  const panelRequested = open || browser?.open === true;
  const [rendered, setRendered] = useState(panelRequested);
  if (panelRequested && !rendered) setRendered(true);
  const propWidth = clampBrowserWidth(browser?.width);
  const [widthState, setWidthState] = useState({ propWidth, width: propWidth });
  const [dragging, setDragging] = useState(false);
  const [address, setAddress] = useState({ tabId: activeTab.id, value: activeTab.url });
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState({ tabId: null, message: '' });
  const [mountedTabIds, setMountedTabIds] = useState([]);
  const [previousActiveTabId, setPreviousActiveTabId] = useState(activeTab.id);
  if (previousActiveTabId !== activeTab.id) {
    setPreviousActiveTabId(activeTab.id);
    const retained = tabs.filter(({ id }) => id === previousActiveTabId || mountedTabIds.includes(id));
    setMountedTabIds(retained.map(({ id }) => id));
  }
  const [favicons, setFavicons] = useState({});
  const [statuses, setStatuses] = useState({});
  const webviews = useRef(new Map());
  const dragStateRef = useRef(null);
  const tabsRef = useRef(null);

  useEffect(() => {
    const node = tabsRef.current?.querySelector('[data-active="true"]');
    node?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId]);

  let widthView = widthState;
  if (!dragging && propWidth !== widthState.propWidth) {
    widthView = { propWidth, width: propWidth };
    setWidthState(widthView);
  }
  const panelWidthView = widthView.width;

  const noticeActive = notice.tabId === activeTab.id && Boolean(notice.message);
  let addressView = address;
  if (address.tabId !== activeTab.id || (!editing && !noticeActive && address.value !== activeTab.url)) {
    addressView = { tabId: activeTab.id, value: activeTab.url };
    setAddress(addressView);
  }

  if (!rendered || !projectId || !partition) return null;

  const activeStatus = statuses[activeTab.id] ?? tabStatusDefaults();
  const activeNotice = notice.tabId === activeTab.id ? notice.message : '';
  const tabIds = new Set(tabs.map((tab) => tab.id));
  const liveIds = new Set(mountedTabIds);
  if (activeTab.id) liveIds.add(activeTab.id);
  const liveTabs = tabs.filter((tab) => liveIds.has(tab.id) && tab.url);
  const atLimit = tabs.length >= BROWSER_MAX_TABS;

  const registerWebview = (tabId, node) => {
    if (!tabId) return;
    if (node) webviews.current.set(tabId, node);
    else webviews.current.delete(tabId);
  };

  const patchTabStatus = (id, patch) => {
    setStatuses((prev) => ({ ...prev, [id]: { ...(prev[id] ?? tabStatusDefaults()), ...patch } }));
  };

  const trackMounted = (ids) => {
    setMountedTabIds((prev) => {
      const next = prev.filter((id) => tabIds.has(id));
      for (const id of ids) {
        if (id && tabIds.has(id) && !next.includes(id)) next.push(id);
      }
      return next;
    });
  };

  const handleActivateTab = (id) => {
    if (!id || id === activeTabId) return;
    trackMounted([activeTabId, id]);
    onActivateTab?.(id);
  };

  const handleNewTab = () => {
    trackMounted([activeTabId]);
    onNewTab?.();
  };

  const handleCloseTab = (id) => {
    setMountedTabIds((prev) => prev.filter((entry) => entry !== id && tabIds.has(entry)));
    setStatuses((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setFavicons((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
    onCloseTab?.(id);
  };

  const handleTitle = (id, title) => {
    const tab = tabs.find((entry) => entry.id === id);
    if (!tab) return;
    if (normalizeBrowserTabTitle(title) === tab.title) return;
    onSetTabTitle?.(id, title);
  };

  const handleFavicon = (id, candidates) => {
    const icon = pickBrowserFavicon(candidates);
    setFavicons((prev) => {
      if ((prev[id] ?? null) === icon) return prev;
      const next = { ...prev };
      if (icon) next[id] = icon;
      else delete next[id];
      return next;
    });
  };

  const reload = () => {
    try {
      webviews.current.get(activeTab.id)?.reload?.();
    } catch {
      /* Ignore reload before attach. */
    }
  };

  const submitAddress = (event) => {
    event.preventDefault();
    const normalized = normalizeBrowserUrl(addressView.value);
    if (!normalized) {
      setNotice({ tabId: activeTab.id, message: 'Enter a valid http or https address.' });
      return;
    }
    setNotice({ tabId: null, message: '' });
    setAddress({ tabId: activeTab.id, value: normalized });
    if (normalized === activeTab.url) {
      reload();
      return;
    }
    onNavigateTab?.(activeTab.id, normalized);
  };

  const startResize = (event) => {
    event.preventDefault();
    event.stopPropagation();
    setDragging(true);
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: panelWidthView,
      nextWidth: panelWidthView,
    };
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      /* Pointer capture is optional. */
    }
  };

  const moveResize = (event) => {
    const drag = dragStateRef.current;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const next = resizeBrowserWidth({
      startWidth: drag.startWidth,
      startX: drag.startX,
      currentX: event.clientX,
    });
    drag.nextWidth = next;
    setWidthState((prev) => (prev.width === next ? prev : { ...prev, width: next }));
  };

  const finishResize = (event) => {
    const drag = dragStateRef.current;
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
    dragStateRef.current = null;
    setDragging(false);
    try {
      event.currentTarget.releasePointerCapture?.(drag.pointerId);
    } catch {
      /* Pointer capture may already be released. */
    }
    if (drag.nextWidth !== drag.startWidth) onUpdate?.({ width: drag.nextWidth });
  };

  const resizeWithKeyboard = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowLeft' ? 16 : -16;
    const next = clampBrowserWidth(panelWidthView + delta);
    if (next === panelWidthView) return;
    setWidthState((prev) => (prev.width === next ? prev : { ...prev, width: next }));
    onUpdate?.({ width: next });
  };

  return (
    <aside
      className={'browser-panel' + (open ? '' : ' browser-panel-hidden')}
      aria-label="Project browser"
      aria-hidden={!open}
      style={{ width: `${panelWidthView}px` }}
    >
      <div
        className="browser-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize browser panel"
        tabIndex={0}
        onPointerDown={startResize}
        onPointerMove={moveResize}
        onPointerUp={finishResize}
        onPointerCancel={finishResize}
        onKeyDown={resizeWithKeyboard}
      />
      <div className="browser-tabs" role="tablist" aria-label="Browser tabs" ref={tabsRef}>
        {tabs.map((tab) => {
          const active = tab.id === activeTab.id;
          const title = browserTabTitle(tab);
          const favicon = favicons[tab.id];
          return (
            <div key={tab.id} className="browser-tab" data-active={active ? 'true' : undefined}>
              <button
                type="button"
                role="tab"
                aria-selected={active}
                className={'browser-tab-main' + (active ? ' active' : '')}
                title={title}
                onClick={() => handleActivateTab(tab.id)}
              >
                {favicon ? (
                  <img className="browser-tab-favicon" src={favicon} alt="" draggable={false} />
                ) : (
                  <Globe size={13} aria-hidden="true" />
                )}
                <span className="browser-tab-title">{title}</span>
              </button>
              <button
                type="button"
                className="browser-tab-close"
                aria-label={`Close tab ${title}`}
                title="Close tab"
                onClick={(event) => {
                  event.stopPropagation();
                  handleCloseTab(tab.id);
                }}
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
          );
        })}
        <button
          type="button"
          className="browser-tab-add"
          aria-label="New browser tab"
          title={atLimit ? 'Browser tab limit reached' : 'New browser tab'}
          data-browser-new-tab="true"
          disabled={atLimit}
          onClick={handleNewTab}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="browser-icon-button browser-open-external"
          aria-label="Open in system browser"
          title="Open in system browser"
          disabled={!activeTab.url}
          onClick={() => activeTab.url && onOpenExternal?.(activeTab.url)}
        >
          <ExternalLink size={13} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="browser-icon-button"
          aria-label="Close browser"
          title="Close browser"
          onClick={() => onClose?.()}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="browser-toolbar">
        <button
          type="button"
          className="browser-icon-button"
          aria-label="Back"
          title="Back"
          disabled={!activeTab.url || !activeStatus.canBack}
          onClick={() => {
            try {
              webviews.current.get(activeTab.id)?.goBack?.();
            } catch {
              /* Ignore history navigation before attach. */
            }
          }}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="browser-icon-button"
          aria-label="Forward"
          title="Forward"
          disabled={!activeTab.url || !activeStatus.canForward}
          onClick={() => {
            try {
              webviews.current.get(activeTab.id)?.goForward?.();
            } catch {
              /* Ignore history navigation before attach. */
            }
          }}
        >
          <ArrowRight size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="browser-icon-button"
          aria-label={activeStatus.loading ? 'Stop loading' : 'Reload page'}
          title={activeStatus.loading ? 'Stop loading' : 'Reload page'}
          disabled={!activeTab.url}
          onClick={() => {
            try {
              const view = webviews.current.get(activeTab.id);
              if (activeStatus.loading) view?.stop?.();
              else view?.reload?.();
            } catch {
              /* Ignore load controls before attach. */
            }
          }}
        >
          {activeStatus.loading ? <X size={14} aria-hidden="true" /> : <RotateCw size={13} aria-hidden="true" />}
        </button>
        <form
          className="browser-address"
          onSubmit={submitAddress}
          onFocus={() => setEditing(true)}
          onBlur={(event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return;
            setEditing(false);
            if (!(notice.tabId === activeTab.id && notice.message)) {
              setAddress({ tabId: activeTab.id, value: activeTab.url });
            }
          }}
        >
          <input
            key={activeTab.id}
            type="text"
            aria-label="Browser address"
            placeholder="Search or enter a URL"
            value={addressView.value}
            spellCheck={false}
            autoComplete="off"
            autoFocus={!activeTab.url}
            onChange={(event) => {
              const value = event.target.value;
              setAddress({ tabId: activeTab.id, value });
              if (notice.tabId === activeTab.id && notice.message) setNotice({ tabId: null, message: '' });
            }}
          />
          <button
            type="submit"
            className="browser-icon-button"
            aria-label="Go to address"
            title="Go"
            onMouseDown={(event) => event.preventDefault()}
          >
            <CornerUpRight size={13} aria-hidden="true" />
          </button>
        </form>
      </div>
      {(activeNotice || activeStatus.error) && (
        <div className="browser-notice" role="status">
          <span>{activeNotice || 'Could not load this page.'}</span>
          {activeStatus.error && !activeNotice && (
            <button type="button" className="browser-retry" onClick={reload}>
              Retry
            </button>
          )}
        </div>
      )}
      <div className="browser-body">
        {!activeTab.url && (
          <div className="browser-empty">
            <p>Enter a URL to start browsing.</p>
          </div>
        )}
        {liveTabs.map((tab) => (
          <BrowserTabView
            key={tab.id}
            tab={tab}
            active={tab.id === activeTab.id}
            partition={partition}
            projectId={projectId}
            registerWebview={registerWebview}
            onNavigate={(url) => onNavigateTab?.(tab.id, url)}
            onStatus={(patch) => patchTabStatus(tab.id, patch)}
            onTitle={(title) => handleTitle(tab.id, title)}
            onFavicon={(favicons) => handleFavicon(tab.id, favicons)}
          />
        ))}
      </div>
    </aside>
  );
}
