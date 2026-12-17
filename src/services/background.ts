// Fire-and-forget tasks (e.g. stale wishlist refresh) that tests/CLI can await. In the API Lambda they're skipped
// (a frozen Lambda can't finish them): the API hands the same work to the worker instead (see worker-notify).
const pending = new Set<Promise<unknown>>();
let skip = false;

export function skipBackgroundTasks(on = true): void {
  skip = on;
}

export function runInBackground(label: string, task: () => Promise<unknown>): void {
  if (skip) return;
  const p = task()
    .catch((e) => console.error(`[background] ${label} failed:`, e))
    .finally(() => pending.delete(p));
  pending.add(p);
}

export async function flushBackground(): Promise<void> {
  while (pending.size) await Promise.all([...pending]);
}
