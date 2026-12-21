const MAX_LCS_CELLS = 40_000;

const HEADER_PATTERNS = [/^Index: /, /^=+$/, /^--- /, /^\+\+\+ /, /^diff --git /, /^\\ No newline at end of file/];

function normalizeText(text) {
  return text.replace(/\r\n?/g, '\n');
}

function splitLines(text) {
  if (text === '') return [];
  const lines = normalizeText(text).split('\n');
  if (lines.at(-1) === '') lines.pop();
  return lines;
}

export function parsePatch(patch) {
  const lines = [];
  let oldNumber = 1;
  let newNumber = 1;
  let sawHunk = false;
  for (const raw of splitLines(patch)) {
    if (HEADER_PATTERNS.some((pattern) => pattern.test(raw))) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      sawHunk = true;
      oldNumber = Number(hunk[1]);
      newNumber = Number(hunk[2]);
      lines.push({ type: 'hunk', oldLine: null, newLine: null, text: raw });
      continue;
    }
    if (raw.startsWith('+')) {
      lines.push({ type: 'add', oldLine: null, newLine: newNumber++, text: raw.slice(1) });
    } else if (raw.startsWith('-')) {
      lines.push({ type: 'del', oldLine: oldNumber++, newLine: null, text: raw.slice(1) });
    } else {
      const text = raw.startsWith(' ') ? raw.slice(1) : raw;
      lines.push({ type: 'context', oldLine: oldNumber++, newLine: newNumber++, text });
    }
  }
  if (!sawHunk && lines.length === 0) return [];
  return lines;
}

export function hasBody(lines) {
  return lines.some((line) => line.type !== 'hunk');
}

function inputPath(input) {
  if (!input || typeof input !== 'object') return '';
  if (typeof input.filePath === 'string' && input.filePath) return input.filePath;
  if (typeof input.path === 'string' && input.path) return input.path;
  return '';
}

function readString(input, ...keys) {
  for (const key of keys) {
    if (typeof input?.[key] === 'string') return input[key];
  }
  return undefined;
}

function lcsMiddle(oldLines, newLines, oldStart, newStart) {
  if (oldLines.length * newLines.length > MAX_LCS_CELLS) {
    return [
      ...oldLines.map((text, index) => ({
        type: 'del',
        oldLine: oldStart + index,
        newLine: null,
        text,
      })),
      ...newLines.map((text, index) => ({
        type: 'add',
        oldLine: null,
        newLine: newStart + index,
        text,
      })),
    ];
  }
  const rows = oldLines.length;
  const cols = newLines.length;
  const table = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = cols - 1; j >= 0; j--) {
      table[i][j] = oldLines[i] === newLines[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const lines = [];
  let i = 0;
  let j = 0;
  let oldNumber = oldStart;
  let newNumber = newStart;
  while (i < rows || j < cols) {
    if (i < rows && j < cols && oldLines[i] === newLines[j]) {
      lines.push({ type: 'context', oldLine: oldNumber++, newLine: newNumber++, text: oldLines[i] });
      i++;
      j++;
    } else if (j >= cols || (i < rows && table[i + 1][j] >= table[i][j + 1])) {
      lines.push({ type: 'del', oldLine: oldNumber++, newLine: null, text: oldLines[i] });
      i++;
    } else {
      lines.push({ type: 'add', oldLine: null, newLine: newNumber++, text: newLines[j] });
      j++;
    }
  }
  return lines;
}

function editFallback(input) {
  const oldText = readString(input, 'oldString', 'oldText');
  const newText = readString(input, 'newString', 'newText');
  if (typeof oldText !== 'string' || typeof newText !== 'string') return null;
  const oldLines = splitLines(oldText);
  const newLines = splitLines(newText);
  if (oldLines.length === newLines.length && oldLines.every((line, index) => line === newLines[index])) {
    return null;
  }
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) {
    prefix++;
  }
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (oldEnd > prefix && newEnd > prefix && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }
  const lines = [];
  for (let index = 0; index < prefix; index++) {
    lines.push({ type: 'context', oldLine: index + 1, newLine: index + 1, text: oldLines[index] });
  }
  lines.push(...lcsMiddle(oldLines.slice(prefix, oldEnd), newLines.slice(prefix, newEnd), prefix + 1, prefix + 1));
  for (let index = 0; index < oldLines.length - oldEnd; index++) {
    lines.push({
      type: 'context',
      oldLine: oldEnd + 1 + index,
      newLine: newEnd + 1 + index,
      text: oldLines[oldEnd + index],
    });
  }
  if (!hasBody(lines)) return null;
  return lines;
}

function writeFallback(input) {
  const content = readString(input, 'content');
  if (typeof content !== 'string') return null;
  const lines = splitLines(content);
  if (lines.length === 0) return null;
  return lines.map((text, index) => ({ type: 'add', oldLine: null, newLine: index + 1, text }));
}

function countLines(lines) {
  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.type === 'add') additions++;
    else if (line.type === 'del') deletions++;
  }
  return { additions, deletions };
}

export function countPatchChanges(patch) {
  if (typeof patch !== 'string' || !patch) return undefined;
  const parsed = parsePatch(patch);
  if (!hasBody(parsed)) return undefined;
  return countLines(parsed);
}

export function toolDiff(item) {
  const name = String(item?.name ?? '').toLowerCase();
  if (name !== 'edit' && name !== 'write') return null;
  if (item.status === 'failed' || item.status === 'stopped') return null;

  const input = item.input && typeof item.input === 'object' ? item.input : {};
  const change = Array.isArray(item.fileChanges) ? item.fileChanges[0] : undefined;

  let lines = [];
  let fromMetadata = false;
  if (typeof change?.patch === 'string' && change.patch) {
    const parsed = parsePatch(change.patch);
    if (hasBody(parsed)) {
      lines = parsed;
      fromMetadata = true;
    }
  }
  if (!fromMetadata) {
    lines = (name === 'edit' ? editFallback(input) : writeFallback(input)) || [];
  }
  if (!hasBody(lines)) return null;

  const counted = countLines(lines);
  const validAdditions =
    Number.isSafeInteger(change?.additions) && change.additions >= 0 ? change.additions : undefined;
  const validDeletions =
    Number.isSafeInteger(change?.deletions) && change.deletions >= 0 ? change.deletions : undefined;
  const path = (typeof change?.path === 'string' && change.path) || inputPath(input);
  return {
    kind: name,
    path,
    additions: validAdditions ?? counted.additions,
    deletions: validDeletions ?? counted.deletions,
    lines,
  };
}
