import { useEffect, useRef, useState } from 'react';
import { allowedGuestUrl } from '../../shared/browser.js';

export function BrowserTabView({
  tab,
  active,
  partition,
  projectId,
  registerWebview,
  onNavigate,
  onStatus,
  onTitle,
  onFavicon,
}) {
  const tabId = tab?.id;
  const tabUrl = typeof tab?.url === 'string' ? tab.url : '';
  const hasWebview = Boolean(tabId && tabUrl && partition);
  const [src] = useState(tabUrl);
  const webviewRef = useRef(null);
  const loadedUrlRef = useRef(tabUrl);
  const lastReportedUrlRef = useRef(tabUrl);
  const onNavigateRef = useRef(onNavigate);
  const onStatusRef = useRef(onStatus);
  const onTitleRef = useRef(onTitle);
  const onFaviconRef = useRef(onFavicon);
  const registerWebviewRef = useRef(registerWebview);

  useEffect(() => {
    onNavigateRef.current = onNavigate;
    onStatusRef.current = onStatus;
    onTitleRef.current = onTitle;
    onFaviconRef.current = onFavicon;
    registerWebviewRef.current = registerWebview;
  }, [onNavigate, onStatus, onTitle, onFavicon, registerWebview]);

  useEffect(() => {
    lastReportedUrlRef.current = tabUrl;
  }, [tabUrl]);

  useEffect(() => {
    if (loadedUrlRef.current === tabUrl) return;
    loadedUrlRef.current = tabUrl;
    const view = webviewRef.current;
    if (!view || !tabUrl) return;
    try {
      if (view.getURL?.() === tabUrl || view.getAttribute('src') === tabUrl) return;
      const pending = view.loadURL?.(tabUrl);
      if (pending && typeof pending.catch === 'function') pending.catch(() => {});
    } catch {
      /* The webview may still be attaching. */
    }
  }, [tabUrl]);

  useEffect(() => {
    if (!hasWebview) return undefined;
    const view = webviewRef.current;
    if (!view) return undefined;
    registerWebviewRef.current?.(tabId, view);

    const historyStatus = () => {
      try {
        return {
          canBack: Boolean(view.canGoBack?.()),
          canForward: Boolean(view.canGoForward?.()),
        };
      } catch {
        return {};
      }
    };
    const bind = () => {
      try {
        const contentsId = view.getWebContentsId();
        void window.golem.workspace.bindBrowserTab({ projectId, tabId, contentsId }).catch(() => {});
      } catch {
        // The guest has not attached yet.
      }
    };
    const onStart = () => {
      bind();
      onStatusRef.current?.({ loading: true, error: false });
    };
    const onStop = () => onStatusRef.current?.({ loading: false, ...historyStatus() });
    const onNavigateEvent = (event) => {
      if (event?.isMainFrame === false) return;
      const next = allowedGuestUrl(event?.url);
      if (!next) return;
      onStatusRef.current?.(historyStatus());
      if (next === lastReportedUrlRef.current) return;
      lastReportedUrlRef.current = next;
      onNavigateRef.current?.(next);
    };
    const onDomReady = () => {
      onStatusRef.current?.(historyStatus());
      bind();
    };
    const onFail = (event) => {
      if (!event?.isMainFrame || event?.errorCode === -3) return;
      onStatusRef.current?.({ loading: false, error: true });
    };
    const onPageTitle = (event) => onTitleRef.current?.(String(event?.title ?? ''));
    const onPageFavicon = (event) => onFaviconRef.current?.(Array.isArray(event?.favicons) ? event.favicons : []);

    bind();
    view.addEventListener('did-start-loading', onStart);
    view.addEventListener('did-stop-loading', onStop);
    view.addEventListener('did-navigate', onNavigateEvent);
    view.addEventListener('did-navigate-in-page', onNavigateEvent);
    view.addEventListener('dom-ready', onDomReady);
    view.addEventListener('did-fail-load', onFail);
    view.addEventListener('page-title-updated', onPageTitle);
    view.addEventListener('page-favicon-updated', onPageFavicon);
    return () => {
      registerWebviewRef.current?.(tabId, null);
      view.removeEventListener('did-start-loading', onStart);
      view.removeEventListener('did-stop-loading', onStop);
      view.removeEventListener('did-navigate', onNavigateEvent);
      view.removeEventListener('did-navigate-in-page', onNavigateEvent);
      view.removeEventListener('dom-ready', onDomReady);
      view.removeEventListener('did-fail-load', onFail);
      view.removeEventListener('page-title-updated', onPageTitle);
      view.removeEventListener('page-favicon-updated', onPageFavicon);
    };
  }, [hasWebview, projectId, tabId]);

  if (!hasWebview) return null;

  return (
    <div className={'browser-tab-view' + (active ? ' active' : '')} hidden={!active} data-browser-tab-view={tabId}>
      <webview
        ref={webviewRef}
        className="browser-webview"
        data-browser-webview="true"
        data-browser-tab-id={tabId}
        partition={partition}
        src={src}
      />
    </div>
  );
}

export default BrowserTabView;
