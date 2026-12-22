import { toolDiff } from '../../shared/toolDiff.js';

export function diffRevealLine(diff) {
  const lines = Array.isArray(diff?.lines) ? diff.lines : [];
  const added = lines.find((line) => line?.type === 'add' && Number.isInteger(line.newLine));
  if (added) return added.newLine;
  const numbered = lines.find((line) => Number.isInteger(line?.newLine));
  return numbered ? numbered.newLine : 1;
}

export { toolDiff };
