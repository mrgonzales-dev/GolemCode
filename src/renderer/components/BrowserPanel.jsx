import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, CornerUpRight, ExternalLink, Globe, RotateCw, X } from 'lucide-react';
import { browserPartition, clampBrowserWidth, normalizeBrowserUrl } from '../../shared/browser.js';
import { resizeBrowserWidth } from '../lib/browserPanel.js';

function BrowserWebview({ webviewRef, partition, initialUrl }) {
  const [src] = useState(initialUrl);
  return (
    <webview
      ref={webviewRef}
      className="browser-webview"
      data-browser-webview="true"
      partition={partition}
      src={src}
    />
  );
}

export function BrowserPanel({
  open,
  projectId,
  url = '',
  width,
  onNavigate,
  onWidthChange,
  onOpenExternal,
}) {
  const partition = browserPartition(projectId);
  const [panelWidth, setPanelWidth] = useState(() => clampBrowserWidth(width));
  const [address, setAddress] = useState(url);
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [canBack, setCanBack] = useState(false);
  const [canForward, setCanForward] = useState(false);
  const webviewRef = useRef(null);
  const loadedUrlRef = useRef(url);
  const lastReportedUrlRef = useRef(url);
  const editingRef = useRef(false);
  const draggingRef = useRef(false);
  const dragStateRef = useRef(null);
  const onNavigateRef = useRef(onNavigate);

  useEffect(() => {
    onNavigateRef.current = onNavigate;
  }, [onNavigate]);

  useEffect(() => {
    if (!editingRef.current) setAddress(url);
    lastReportedUrlRef.current = url;
  }, [url]);

  useEffect(() => {
    if (!draggingRef.current) setPanelWidth(clampBrowserWidth(width));
  }, [width]);

  useEffect(() => {
    if (loadedUrlRef.current === url) return;
    loadedUrlRef.current = url;
    const view = webviewRef.current;
    if (!view || !url) return;
    try {
      if (view.getURL?.() === url || view.getAttribute('src') === url) return;
      const pending = view.loadURL?.(url);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      /* The webview may still be attaching. */
    }
  }, [url]);

  const hasWebview = Boolean(url);

  useEffect(() => {
    const view = webviewRef.current;
    if (!hasWebview || !view) return;

    const syncHistory = () => {
      try {
        setCanBack(Boolean(view.canGoBack?.()));
        setCanForward(Boolean(view.canGoForward?.()));
      } catch {
        /* Ignore history queries before attach. */
      }
    };
    const onStart = () => {
      setLoading(true);
      setLoadError(false);
    };
    const onStop = () => {
      setLoading(false);
      syncHistory();
    };
    const onNavigateEvent = (event) => {
      if (event?.isMainFrame === false) return;
      const next = event?.url;
      if (typeof next !== 'string') return;
      if (next !== 'about:blank' && normalizeBrowserUrl(next) === null) return;
      if (!editingRef.current) setAddress(next);
      syncHistory();
      if (next !== lastReportedUrlRef.current) {
        lastReportedUrlRef.current = next;
        onNavigateRef.current?.(next);
      }
    };
    const onFail = (event) => {
      if (!event?.isMainFrame || event.errorCode === -3) return;
      setLoadError(true);
      setLoading(false);
      syncHistory();
    };
    const onDomReady = () => syncHistory();

    view.addEventListener('did-start-loading', onStart);
    view.addEventListener('did-stop-loading', onStop);
    view.addEventListener('did-navigate', onNavigateEvent);
    view.addEventListener('did-navigate-in-page', onNavigateEvent);
    view.addEventListener('dom-ready', onDomReady);
    view.addEventListener('did-fail-load', onFail);
    syncHistory();
    return () => {
      view.removeEventListener('did-start-loading', onStart);
      view.removeEventListener('did-stop-loading', onStop);
      view.removeEventListener('did-navigate', onNavigateEvent);
      view.removeEventListener('did-navigate-in-page', onNavigateEvent);
      view.removeEventListener('dom-ready', onDomReady);
      view.removeEventListener('did-fail-load', onFail);
    };
  }, [hasWebview, projectId]);

  if (!open || !projectId || !partition) return null;

  const reload = () => {
    try {
      webviewRef.current?.reload?.();
    } catch {
      /* Ignore reload before attach. */
    }
  };

  const submitAddress = (event) => {
    event.preventDefault();
    const normalized = normalizeBrowserUrl(address);
    if (!normalized) {
      setNotice('Enter a valid http or https address.');
      setLoadError(false);
      return;
    }
    setNotice('');
    setLoadError(false);
    editingRef.current = false;
    setAddress(normalized);
    if (normalized === url) {
      reload();
      return;
    }
    lastReportedUrlRef.current = normalized;
    onNavigate?.(normalized);
  };

  const startResize = (event) => {
    event.preventDefault();
    event.stopPropagation();
    draggingRef.current = true;
    dragStateRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: panelWidth,
      nextWidth: panelWidth,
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
    setPanelWidth(next);
  };

  const finishResize = (event) => {
    const drag = dragStateRef.current;
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) return;
    dragStateRef.current = null;
    draggingRef.current = false;
    try {
      event.currentTarget.releasePointerCapture?.(drag.pointerId);
    } catch {
      /* Pointer capture may already be released. */
    }
    if (drag.nextWidth !== drag.startWidth) onWidthChange?.(drag.nextWidth);
  };

  const resizeWithKeyboard = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const delta = event.key === 'ArrowLeft' ? 16 : -16;
    const next = clampBrowserWidth(panelWidth + delta);
    if (next === panelWidth) return;
    setPanelWidth(next);
    onWidthChange?.(next);
  };

  return (
    <aside className="browser-panel" aria-label="Project browser" style={{ width: `${panelWidth}px` }}>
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
      <div className="browser-header">
        <Globe size={14} aria-hidden="true" />
        <span>Browser</span>
        <button
          type="button"
          className="browser-icon-button browser-open-external"
          aria-label="Open in system browser"
          title="Open in system browser"
          disabled={!url}
          onClick={() => url && onOpenExternal?.(url)}
        >
          <ExternalLink size={13} aria-hidden="true" />
        </button>
      </div>
      <div className="browser-toolbar">
        <button
          type="button"
          className="browser-icon-button"
          aria-label="Back"
          title="Back"
          disabled={!url || !canBack}
          onClick={() => {
            try {
              webviewRef.current?.goBack?.();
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
          disabled={!url || !canForward}
          onClick={() => {
            try {
              webviewRef.current?.goForward?.();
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
          aria-label={loading ? 'Stop loading' : 'Reload page'}
          title={loading ? 'Stop loading' : 'Reload page'}
          disabled={!url}
          onClick={() => {
            try {
              if (loading) webviewRef.current?.stop?.();
              else webviewRef.current?.reload?.();
            } catch {
              /* Ignore load controls before attach. */
            }
          }}
        >
          {loading ? <X size={14} aria-hidden="true" /> : <RotateCw size={13} aria-hidden="true" />}
        </button>
        <form className="browser-address" onSubmit={submitAddress}>
          <input
            type="text"
            aria-label="Browser address"
            placeholder="Search or enter a URL"
            value={address}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              setAddress(event.target.value);
              if (notice) setNotice('');
            }}
            onFocus={() => {
              editingRef.current = true;
            }}
            onBlur={() => {
              editingRef.current = false;
              if (!notice) setAddress(url);
            }}
          />
          <button type="submit" className="browser-icon-button" aria-label="Go to address" title="Go">
            <CornerUpRight size={13} aria-hidden="true" />
          </button>
        </form>
      </div>
      {(notice || loadError) && (
        <div className="browser-notice" role="status">
          <span>{notice || 'Could not load this page.'}</span>
          {loadError && !notice && (
            <button type="button" className="browser-retry" onClick={reload}>
              Retry
            </button>
          )}
        </div>
      )}
      <div className="browser-body">
        {url ? (
          <BrowserWebview webviewRef={webviewRef} partition={partition} initialUrl={url} />
        ) : (
          <div className="browser-empty">
            <p>Enter a URL to start browsing.</p>
          </div>
        )}
      </div>
    </aside>
  );
}
