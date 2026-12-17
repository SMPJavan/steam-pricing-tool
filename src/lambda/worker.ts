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
const BACKGROUND_SHARE = 0.25;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function handler(event: WorkerEvent, context: { getRemainingTimeInMillis(): number }) {
  await loadSecrets();
  const deps = await getServiceDeps();
  const log = (msg: string) => console.log(`[worker] ${msg}`);

  // Background fetches (a first ITAD history backfill can take many minutes) get at most BACKGROUND_SHARE of the
  // run; the job queue drains meanwhile, and anything unfinished resumes on the next run (fetches are incremental).
  let background: Promise<void> = Promise.resolve();
  const overview = async (steamId: string, region: Parameters<typeof getOverviewWith>[2], refresh: boolean) => {
    try {
      await getOverviewWith(deps, steamId, region, { refresh });
      background = flushBackground();
    } catch (e) {
      log(`overview ${steamId} failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  if (event.type === "refresh") {
    for (const w of await wishlistsToRefresh(deps.db)) await overview(w.steamId, w.region, true);
  } else if (event.type === "overview") {
    await overview(event.steamId, event.region, false);
  }

  await Promise.race([background, sleep(Math.max(0, context.getRemainingTimeInMillis() * BACKGROUND_SHARE))]);

  const jobDeps = { db: deps.db, aks: await createAksApi() };
  if (await ensureCatalogFresh(deps.db)) log("catalog stale: refresh enqueued");
  let processed = 0;
  while (context.getRemainingTimeInMillis() > RESERVE_MS) {
    const res = await processNextJob(jobDeps);
    if (!res) break;
    processed++;
    log(`${res.job.kind} ${res.job.key} (attempt ${res.job.attempts}) ${res.ok ? "ok" : `failed: ${res.error}`}`);
  }
  // Give unfinished background fetches the rest of the run (they'd be frozen mid-request otherwise).
  await Promise.race([background, sleep(Math.max(0, context.getRemainingTimeInMillis() - RESERVE_MS))]);
  if (context.getRemainingTimeInMillis() <= RESERVE_MS && (await countActive(deps.db)) > 0) {
    const { notifyWorker } = await import("@/lib/worker-notify");
    await notifyWorker({ type: "drain" }, Date.now() + 60_000); // bypass this instance's throttle
    log("time up: handed remaining jobs to a new invocation");
  }
  return { processed };
}
