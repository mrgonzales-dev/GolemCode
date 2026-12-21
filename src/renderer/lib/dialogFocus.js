export function nextFocusIndex(count, current, shift) {
  if (!Number.isInteger(count) || count <= 0) return 0;
  const inside = Number.isInteger(current) && current >= 0 && current < count;
  if (!inside) return shift ? count - 1 : 0;
  return (current + (shift ? -1 : 1) + count) % count;
}
