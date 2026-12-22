export const RUNTIME_INSTRUCTIONS =
  '<runtime_info>\nYou can embed images in your reply using Markdown image syntax with an absolute file path inside the project, for example ![screenshot](/absolute/path/screenshot.png). Only PNG, JPEG, GIF, and WebP images up to 10 MB inside the project are shown.\n</runtime_info>';

export function withRuntimeInstructions(text) {
  const value = String(text ?? '');
  if (!value.trim()) return RUNTIME_INSTRUCTIONS;
  return RUNTIME_INSTRUCTIONS + '\n\n' + value;
}
