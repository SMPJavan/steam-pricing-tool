// Reading cached AKS data and scheduling aks_history jobs.
import type { Queryable } from "@/db/client";
import { AKS_LOADED_MERCHANT_ID, type AksHistory, type Currency } from "@/domain/types";
import { aksHistoryKey, enqueue, jobStates, type JobStatus } from "@/jobs/queue";
import { DAY, isStale } from "./util";

export const AKS_MAX_AGE = DAY;

/** Cached AKS history for one merchant (default Loaded), or null when never fetched. */
export async function loadAksHistories(
  db: Queryable,
  aksIds: number[],
  currency: Currency,
  merchantId = AKS_LOADED_MERCHANT_ID,
): Promise<Map<number, { history: AksHistory; fetchedAt: Date }>> {
  const out = new Map<number, { history: AksHistory; fetchedAt: Date }>();
  if (!aksIds.length) return out;
  const meta = await db.query(
    "SELECT aks_id, editions, regions, merchants, fetched_at FROM aks_meta WHERE currency = $1 AND aks_id = ANY($2)",
    [currency, aksIds],
  );
  for (const m of meta.rows) {
    out.set(m.aks_id, {
      fetchedAt: m.fetched_at,
      history: { aksId: m.aks_id, currency, editions: m.editions, regions: m.regions, merchants: m.merchants, records: [] },
    });
  }
  const recs = await db.query(
    `SELECT aks_id, merchant_id, edition_id, region_id, price, start_ts, end_ts FROM aks_records
     WHERE currency = $1 AND aks_id = ANY($2) AND merchant_id = $3 ORDER BY start_ts`,
    [currency, aksIds, merchantId],
  );
  for (const r of recs.rows) {
    out.get(r.aks_id)?.history.records.push({
      merchantId: r.merchant_id,
      editionId: r.edition_id,
      regionId: r.region_id,
      price: r.price,
      start: (r.start_ts as Date).toISOString(),
      end: r.end_ts ? (r.end_ts as Date).toISOString() : null,
    });
  }
  return out;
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
  db: Queryable,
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
      await enqueue(db, { kind: "aks_history", key, payload: { aksId: n.aksId, currency }, priority: n.priority });
      out.set(n.aksId, st?.status === "running" ? "running" : "pending");
    } else if (st) out.set(n.aksId, st.status);
  }
  return out;
}

export async function markRegionViewed(db: Queryable, currency: Currency, now: Date): Promise<void> {
  await db.query(
    `INSERT INTO region_views (currency, last_viewed_at) VALUES ($1, $2)
     ON CONFLICT (currency) DO UPDATE SET last_viewed_at = EXCLUDED.last_viewed_at`,
    [currency, now],
  );
}

export async function viewedCurrencies(db: Queryable): Promise<Currency[]> {
  const { rows } = await db.query<{ currency: Currency }>("SELECT currency FROM region_views ORDER BY currency");
  return rows.map((r) => r.currency);
}
