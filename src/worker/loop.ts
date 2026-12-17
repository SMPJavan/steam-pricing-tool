import type { HandlerDeps } from "@/jobs/handlers";
import { ensureCatalogFresh, processNextJob } from "@/jobs/runner";

export interface LoopOptions {
  idleMs?: number;
  signal: AbortSignal;
  log?: (msg: string) => void;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

/** Consume jobs until aborted. The current job always finishes before exit. */
export async function runWorkerLoop(deps: HandlerDeps, { idleMs = 2000, signal, log = console.log }: LoopOptions) {
  let lastCatalogCheck = 0;
  while (!signal.aborted) {
    try {
      if (Date.now() - lastCatalogCheck > 3_600_000) {
        if (await ensureCatalogFresh(deps.db)) log("catalog stale: refresh enqueued");
        lastCatalogCheck = Date.now();
      }
      const res = await processNextJob(deps);
      if (res) {
        const ok = res.ok ? "ok" : `failed: ${res.error}`;
        log(`${res.job.kind} ${res.job.key} (attempt ${res.job.attempts}) ${ok}`);
      } else await sleep(idleMs, signal);
    } catch (e) {
      log(`worker error: ${e instanceof Error ? e.message : String(e)}`);
      await sleep(idleMs, signal);
    }
  }
}
