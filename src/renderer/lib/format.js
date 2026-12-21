export const formatDirectory = (directory) => directory?.split(/[\\/]/).filter(Boolean).at(-1) || 'Workspace';

export const formatDate = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  const options = { month: 'short', day: 'numeric' };
  if (date.getFullYear() !== new Date().getFullYear()) options.year = 'numeric';
  return new Intl.DateTimeFormat(undefined, options).format(date);
};

export const formatTime = (value) =>
  new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(
    value instanceof Date ? value : new Date(value),
  );

export const formatWorkingDuration = (ms) => {
  const seconds = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 1000)) : 0;
  if (seconds < 60) return seconds + 's';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + 'm';
  return Math.floor(minutes / 60) + 'h ' + (minutes % 60) + 'm';
};

export const formatCreatedAge = (value, now = Date.now()) => {
  const date = value instanceof Date ? value : new Date(value);
  const time = date.getTime();
  if (!Number.isFinite(time)) return '';
  const elapsed = Math.max(0, now - time);
  const seconds = Math.floor(elapsed / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return minutes + 'm ago';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + 'h ago';
  const days = Math.floor(hours / 24);
  if (days < 7) return days + 'd ago';
  return formatDate(date);
};

export const formatDuration = (ms) => {
  const totalMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const seconds = totalMs / 1000;
  if (seconds < 1) return '<1s';
  if (seconds < 10) return Math.round(seconds * 10) / 10 + 's';
  const totalSeconds = Math.round(seconds);
  if (totalSeconds < 60) return totalSeconds + 's';
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainder = totalSeconds % 60;
  if (hours === 0) return minutes + 'm ' + remainder + 's';
  if (minutes > 0) return hours + 'h ' + minutes + 'm ' + remainder + 's';
  return remainder > 0 ? hours + 'h ' + remainder + 's' : hours + 'h';
};
