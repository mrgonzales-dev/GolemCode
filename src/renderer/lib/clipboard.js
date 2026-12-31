// Clipboard writes for renderer Copy buttons.
//
// The async Clipboard API is the standard path, but Electron can deny it via
// the session permission handler or fail it when the document is not focused.
// The preload bridge exposes the main-process clipboard module as a reliable
// fallback, and a hidden-textarea execCommand covers plain browser contexts.
// Every backend is best-effort; the returned boolean drives Copied/Failed UI.

function asText(value) {
  if (value === null || value === undefined) return '';
  return typeof value === 'string' ? value : String(value);
}

async function writeWithClipboardApi(text) {
  try {
    const writeText = globalThis.navigator?.clipboard?.writeText;
    if (typeof writeText !== 'function') return false;
    await writeText.call(globalThis.navigator.clipboard, text);
    return true;
  } catch {
    return false;
  }
}

async function writeWithIpc(text) {
  try {
    const copyText = globalThis.window?.golem?.copyText;
    if (typeof copyText !== 'function') return false;
    await copyText(text);
    return true;
  } catch {
    return false;
  }
}

function writeWithExecCommand(text) {
  try {
    const doc = globalThis.document;
    if (!doc || typeof doc.execCommand !== 'function' || !doc.body) return false;
    const area = doc.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.top = '-9999px';
    area.style.opacity = '0';
    doc.body.appendChild(area);
    area.focus();
    area.select();
    const ok = doc.execCommand('copy');
    area.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

export async function copyToClipboard(value) {
  const text = asText(value);
  if (await writeWithClipboardApi(text)) return true;
  if (await writeWithIpc(text)) return true;
  return writeWithExecCommand(text);
}
