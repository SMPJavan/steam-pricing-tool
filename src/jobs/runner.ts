import { getItem, type Item } from "@/db/dynamo";
import { runJob, type HandlerDeps } from "./handlers";
import { CATALOG_KEY, claim, complete, enqueue, fail, type Job, type JobKind } from "./queue";

export interface ProcessResult {
  job: Job;
  ok: boolean;
  error?: string;
}

/** Claim and run one job. Returns null when nothing is runnable. */
export async function processNextJob(deps: HandlerDeps, kinds?: JobKind[]): Promise<ProcessResult | null> {
  const job = await claim(deps.db, kinds);
  if (!job) return null;
  try {
    await runJob(deps, job);
    await complete(deps.db, job.id);
    return { job, ok: true };
  } catch (e) {
    await fail(deps.db, job.id, e);
    return { job, ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const CATALOG_MAX_AGE_MS = 7 * 86_400_000;

/** Enqueue a catalog refresh when the catalog is missing or older than a week. */
export async function ensureCatalogFresh(db: HandlerDeps["db"]): Promise<boolean> {
  const meta = await getItem<Item & { refreshedAt: string }>(db, "meta", "catalog");
  if (meta && Date.now() - Date.parse(meta.refreshedAt) <= CATALOG_MAX_AGE_MS) return false;
  await enqueue(db, { kind: "aks_catalog_refresh", key: CATALOG_KEY, payload: {}, priority: -100 });
  return true;
}
