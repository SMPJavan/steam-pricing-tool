// Worker Lambda (reserved concurrency 1): runs an overview's background work, the daily refresh, and drains the
// job queue (AKS fetches, 5s apart). Hands itself a "drain" event before its 15-minute limit when jobs remain.
import { ensureCatalogFresh, processNextJob } from "@/jobs/runner";
import { countActive } from "@/jobs/queue";
import type { WorkerEvent } from "@/lib/worker-notify";
import { flushBackground } from "@/services/background";
import { createAksApi, getServiceDeps } from "@/services/deps";
import { getOverviewWith } from "@/services/overview";
import { wishlistsToRefresh } from "@/services/wishlist";
import { loadSecrets } from "./secrets";

/** Stop claiming jobs with this much time left (an AKS fetch can take ~30s, plus the 5s throttle). */
const RESERVE_MS = 90_000;

export async function handler(event: WorkerEvent, context: { getRemainingTimeInMillis(): number }) {
  await loadSecrets();
  const deps = await getServiceDeps();
  const log = (msg: string) => console.log(`[worker] ${msg}`);

  const overview = async (steamId: string, region: Parameters<typeof getOverviewWith>[2], refresh: boolean) => {
    try {
      await getOverviewWith(deps, steamId, region, { refresh });
      await flushBackground();
    } catch (e) {
      log(`overview ${steamId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (event.type === "refresh") {
    for (const w of await wishlistsToRefresh(deps.db)) await overview(w.steamId, w.region, true);
  } else if (event.type === "overview") {
    await overview(event.steamId, event.region, false);
  }

  const jobDeps = { db: deps.db, aks: await createAksApi() };
  if (await ensureCatalogFresh(deps.db)) log("catalog stale: refresh enqueued");
  let processed = 0;
  while (context.getRemainingTimeInMillis() > RESERVE_MS) {
    const res = await processNextJob(jobDeps);
    if (!res) break;
    processed++;
    log(`${res.job.kind} ${res.job.key} (attempt ${res.job.attempts}) ${res.ok ? "ok" : `failed: ${res.error}`}`);
  }
  if (context.getRemainingTimeInMillis() <= RESERVE_MS && (await countActive(deps.db)) > 0) {
    const { notifyWorker } = await import("@/lib/worker-notify");
    await notifyWorker({ type: "drain" }, Date.now() + 60_000); // bypass this instance's throttle
    log("time up: handed remaining jobs to a new invocation");
  }
  return { processed };
}
