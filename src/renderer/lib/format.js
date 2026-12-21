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
