// Reading cached AKS data and scheduling aks_history jobs.
import { batchGet, putItem, scanAll, ungz, type Db } from "@/db/dynamo";
import { AKS_LOADED_MERCHANT_ID, type AksHistory, type Currency } from "@/domain/types";
import { aksHistoryKey, enqueue, jobStates, type JobStatus } from "@/jobs/queue";
import { aksKey, type AksRecordItem, type StoredAksRecord } from "./aks-records";
import { DAY, isStale } from "./util";

export const AKS_MAX_AGE = DAY;

/** Cached AKS history for one merchant (default Loaded), or null when never fetched. */
export async function loadAksHistories(
  db: Db,
  aksIds: number[],
  currency: Currency,
  merchantId = AKS_LOADED_MERCHANT_ID,
): Promise<Map<number, { history: AksHistory; fetchedAt: Date }>> {
  const out = new Map<number, { history: AksHistory; fetchedAt: Date }>();
  if (!aksIds.length) return out;
  const rows = await batchGet<AksRecordItem>(db, "aks", aksIds.map((id) => aksKey(id, currency)));
  for (const aksId of aksIds) {
    const m = rows.get(aksKey(aksId, currency));
    if (!m) continue;
    const records = ungz<StoredAksRecord[]>(m.records, [])
      .filter((r) => r[0] === merchantId)
      .map(([merchant, editionId, regionId, price, start, end]) => ({
        merchantId: merchant,
        editionId,
        regionId,
        price,
        start,
        end,
      }));
    out.set(aksId, {
      fetchedAt: new Date(m.fetchedAt),
      history: { aksId, currency, editions: m.editions, regions: m.regions, merchants: m.merchants, records },
    });
  }
  return out;
}

/** When each game's AKS history was last fetched (absent = never). */
export async function aksFetchedAt(db: Db, aksIds: number[], currency: Currency): Promise<Map<number, Date>> {
  const rows = await batchGet<AksRecordItem>(db, "aks", aksIds.map((id) => aksKey(id, currency)));
  return new Map(aksIds.flatMap((id) => {
    const r = rows.get(aksKey(id, currency));
    return r ? [[id, new Date(r.fetchedAt)] as const] : [];
  }));
}

export interface AksNeed {
  aksId: number;
  priority: number;
  fetchedAt: Date | null;
}

/**
 * Enqueue aks_history for games whose data is missing or older than 24h. Games whose last
 * job failed within the last 24h are not retried yet. Returns latest job state per aksId.
 */
export async function scheduleAksHistory(
  db: Db,
  needs: AksNeed[],
  currency: Currency,
  now: Date,
): Promise<Map<number, JobStatus>> {
  const states = await jobStates(db, "aks_history", needs.map((n) => aksHistoryKey(n.aksId, currency)));
  const out = new Map<number, JobStatus>();
  for (const n of needs) {
    const key = aksHistoryKey(n.aksId, currency);
    const st = states.get(key);
    const recentlyFailed = st?.status === "failed" && !isStale(st.updatedAt, AKS_MAX_AGE, now);
    if (isStale(n.fetchedAt, AKS_MAX_AGE, now) && !recentlyFailed) {
      // Already queued at this urgency or higher: nothing to write.
      const active = st?.status === "pending" || st?.status === "running";
      if (!active || n.priority < st.priority) {
        await enqueue(db, { kind: "aks_history", key, payload: { aksId: n.aksId, currency }, priority: n.priority });
      }
      out.set(n.aksId, st?.status === "running" ? "running" : "pending");
    } else if (st) out.set(n.aksId, st.status);
  }
  return out;
}

export async function markRegionViewed(db: Db, currency: Currency, now: Date): Promise<void> {
  await putItem(db, "meta", { pk: `region#${currency}`, lastViewedAt: now.toISOString() });
}

export async function viewedCurrencies(db: Db): Promise<Currency[]> {
  return (await scanAll(db, "meta"))
    .filter((r) => r.pk.startsWith("region#"))
    .map((r) => r.pk.slice("region#".length) as Currency)
    .sort();
}
