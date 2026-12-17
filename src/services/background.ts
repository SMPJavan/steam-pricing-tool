// Fire-and-forget tasks (e.g. stale wishlist refresh) that tests/CLI can await.
const pending = new Set<Promise<unknown>>();

export function runInBackground(label: string, task: () => Promise<unknown>): void {
  const p = task()
    .catch((e) => console.error(`[background] ${label} failed:`, e))
    .finally(() => pending.delete(p));
  pending.add(p);
}

export async function flushBackground(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
