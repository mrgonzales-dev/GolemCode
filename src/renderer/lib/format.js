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
