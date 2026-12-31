export const RUNTIME_INSTRUCTIONS =
  '<runtime_info>\nYou can embed images in your reply using Markdown image syntax with an absolute file path inside the project, for example ![screenshot](/absolute/path/screenshot.png). Only PNG, JPEG, GIF, and WebP images up to 10 MB inside the project are shown.\nTo publish a static visual above your reply, put self-contained HTML and CSS in a closed Markdown fence labeled html-render (up to 256 KiB). Embed images as raster data URLs. The visual runs in an isolated frame with no scripts or network access. Use a regular html fence to show source code.\n</runtime_info>';

export function withRuntimeInstructions(text) {
  const value = String(text ?? '');
  if (!value.trim()) return RUNTIME_INSTRUCTIONS;
  return RUNTIME_INSTRUCTIONS + '\n\n' + value;
}
