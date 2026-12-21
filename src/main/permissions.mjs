export function allowMediaPermission(permission, requestingUrl, trustedUrl) {
  if (permission !== 'media') return false;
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
