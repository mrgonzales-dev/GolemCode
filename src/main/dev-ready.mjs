import { setTimeout as delay } from 'node:timers/promises';

export async function waitForUrl(url, { timeout = 15_000, interval = 100, fetchImpl = fetch } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      const response = await fetchImpl(url);
      if (response.ok) return;
    } catch {
      /* Keep polling until the deadline. */
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('Vite dev server did not start.');
    await delay(Math.min(interval, remaining));
  }
}
