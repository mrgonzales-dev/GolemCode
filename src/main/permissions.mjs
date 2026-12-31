// Write-only clipboard permissions requested by navigator.clipboard.writeText.
// Electron routes the async Clipboard API through clipboard-sanitized-write.
// Clipboard reads stay denied: pasting works through paste events, and the app
// has no clipboard-read feature.
const CLIPBOARD_WRITE_PERMISSIONS = new Set(['clipboard-write', 'clipboard-sanitized-write']);

function matchesTrustedDocument(requestingUrl, trustedUrl) {
  try {
    const requested = new URL(requestingUrl);
    const trusted = new URL(trustedUrl);
    requested.hash = '';
    trusted.hash = '';
    return requested.href === trusted.href;
  } catch {
    return false;
  }
}

export function allowMediaPermission(permission, requestingUrl, trustedUrl) {
  return permission === 'media' && matchesTrustedDocument(requestingUrl, trustedUrl);
}

// Single policy for the main renderer session. Media is limited to the trusted
// document (voice dictation); clipboard writes are allowed for the same
// document so the in-app Copy buttons can use the async Clipboard API.
export function allowRendererPermission(permission, requestingUrl, trustedUrl) {
  if (permission === 'media') return allowMediaPermission(permission, requestingUrl, trustedUrl);
  if (CLIPBOARD_WRITE_PERMISSIONS.has(permission)) {
    return matchesTrustedDocument(requestingUrl, trustedUrl);
  }
  return false;
}
