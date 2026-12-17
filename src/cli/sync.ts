// pnpm sync <steam profile> [--country GB]
// Warms caches for a wishlist: runs the overview, then processes jobs inline until done.
import { parseArgs } from "node:util";
import { closePool } from "@/db/client";
import { resolveRegion } from "@/domain/regions";
import { countActive } from "@/jobs/queue";
import { processNextJob } from "@/jobs/runner";
import { getOverview, getProfileCountry, resolveProfile } from "@/services";
import { flushBackground } from "@/services/background";
import { createAksApi, getServiceDeps } from "@/services/deps";

const { positionals, values } = parseArgs({ allowPositionals: true, options: { country: { type: "string" } } });
const input = positionals[0];
if (!input) {
  console.error("Usage: pnpm sync <steam profile url | vanity | steamid64> [--country GB]");
  process.exit(2);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const { steamId } = await resolveProfile(input!);
  const region = resolveRegion(values.country ?? (await getProfileCountry(steamId).catch(() => null)));
  console.log(`Steam ID ${steamId}, region ${region.country} (${region.currency})`);
  const deps = { db: (await getServiceDeps()).db, aks: await createAksApi() };

  let refresh = true;
  for (;;) {
    const ov = await getOverview(steamId, region, { refresh });
    refresh = false;
    if (ov.status === "private") {
      console.error("Wishlist is private. Set Steam profile > Privacy > Game details to Public.");
      process.exitCode = 1;
      return;
    }
    const { done, total } = ov.progress;
    const catalogPending = await countActive(deps.db, "aks_catalog_refresh");
    console.log(`${ov.rows.length} games · Loaded data: ${done}/${total}${catalogPending ? " · loading AKS catalog" : ""}`);
    if (done >= total && !catalogPending) break;
    const res = await processNextJob(deps);
    if (res) console.log(`  ${res.job.kind} ${res.job.key} ${res.ok ? "ok" : `failed: ${res.error}`}`);
    else await sleep(5000); // waiting on retry backoff or another worker
  }
  console.log("Sync complete.");
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await flushBackground();
    await closePool();
  });
