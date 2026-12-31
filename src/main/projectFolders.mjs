import { readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

const separators = sep === '\\' ? /[/\\]/ : /\//;
const trailingSeparator = sep === '\\' ? /[/\\]$/ : /\/$/;
const ignoredSymlinkErrors = new Set(['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM']);
const folderPath = (path) => (trailingSeparator.test(path) ? path : path + sep);

async function isDirectory(entry, path) {
  if (entry.isDirectory()) return true;
  if (!entry.isSymbolicLink()) return false;
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (ignoredSymlinkErrors.has(error.code)) return false;
    throw error;
  }
}

export async function browseProjectFolders(input, home = homedir()) {
  if (typeof input !== 'string' || input.includes('\0') || input.length > 32768) {
    throw new Error('Enter a valid folder path.');
  }
  let path = input || folderPath(home);
  if (path === '~') path = folderPath(home);
  if (path[0] === '~' && separators.test(path[1] ?? '')) path = folderPath(home) + path.slice(2);

  const absolute = isAbsolute(path) ? path : folderPath(home) + path;
  const target = resolve(absolute);
  const leaf = absolute.split(separators).at(-1);
  const browsing = target === dirname(target) || !leaf || leaf === '.' || leaf === '..';
  const directory = browsing ? target : dirname(target);
  const filter = browsing ? '' : leaf.toLowerCase();
  const parent = dirname(directory);
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    throw new Error('This folder could not be opened. Check the path or use the system picker.');
  }

  const matches = entries
    .filter(({ name }) => (filter ? name.toLowerCase().includes(filter) : !name.startsWith('.')))
    .sort((a, b) => {
      const rank = (name) => {
        const lower = name.toLowerCase();
        if (name === leaf) return 0;
        if (lower === filter) return 1;
        return lower.startsWith(filter) ? 2 : 3;
      };
      return rank(a.name) - rank(b.name) || a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  const folders = [];
  for (const entry of matches) {
    const fullPath = join(directory, entry.name);
    if (await isDirectory(entry, fullPath)) {
      folders.push({ name: entry.name, path: folderPath(fullPath) });
      if (folders.length === 100) break;
    }
  }

  const exact = folders.find(({ name }) => (sep === '\\' ? name.toLowerCase() === filter : name === leaf));
  return {
    directory: folderPath(directory),
    parent: !filter && parent !== directory ? folderPath(parent) : null,
    folders,
    target: browsing ? folderPath(directory) : (exact?.path ?? null),
  };
}
