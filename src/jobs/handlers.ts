// Job handlers: plain functions of (deps, payload) so they can run in the worker,
// the sync CLI, or a future Lambda.
import type pg from "pg";
import { withTx } from "@/db/client";
import type { AksApi } from "@/domain/ports";
import type { AksCatalogEntry, AksHistory, AksRecord } from "@/domain/types";
import type { Job, JobKind, JobPayloads } from "./queue";

export interface HandlerDeps {
  db: pg.Pool;
  aks: AksApi;
}

/**
 * AKS can return several records for the same merchant/edition/region/start; one upsert
 * statement can't touch a row twice. Keep the longest (open > later end), then cheapest.
 */
export function dedupeAksRecords(records: AksRecord[]): AksRecord[] {
  const byKey = new Map<string, AksRecord>();
  const endMs = (r: AksRecord) => (r.end === null ? Infinity : Date.parse(r.end));
  for (const r of records) {
    const key = `${r.merchantId}|${r.editionId}|${r.regionId}|${Date.parse(r.start)}`;
    const prev = byKey.get(key);
    if (!prev || endMs(r) > endMs(prev) || (endMs(r) === endMs(prev) && r.price < prev.price)) byKey.set(key, r);
  }
  return [...byKey.values()];
}

/** Catalog has ids listed twice with different names; last one wins. */
export function dedupeCatalog(entries: AksCatalogEntry[]): AksCatalogEntry[] {
  return [...new Map(entries.map((e) => [e.id, e])).values()];
}

export async function saveAksHistory(db: pg.Pool, h: AksHistory, now = new Date()): Promise<void> {
  await withTx(db, async (c) => {
    await c.query(
      `INSERT INTO aks_meta (aks_id, currency, editions, regions, merchants, fetched_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (aks_id, currency) DO UPDATE SET
         editions = EXCLUDED.editions, regions = EXCLUDED.regions,
         merchants = EXCLUDED.merchants, fetched_at = EXCLUDED.fetched_at`,
      [h.aksId, h.currency, JSON.stringify(h.editions), JSON.stringify(h.regions), JSON.stringify(h.merchants), now],
    );
    const records = dedupeAksRecords(h.records);
    const CHUNK = 5000;
    for (let i = 0; i < records.length; i += CHUNK) {
      const recs = records.slice(i, i + CHUNK);
      await c.query(
        `INSERT INTO aks_records (aks_id, currency, merchant_id, edition_id, region_id, price, start_ts, end_ts)
         SELECT $1, $2, * FROM unnest($3::int[], $4::text[], $5::text[], $6::numeric[], $7::timestamptz[], $8::timestamptz[])
         ON CONFLICT (aks_id, currency, merchant_id, edition_id, region_id, start_ts)
         DO UPDATE SET price = EXCLUDED.price, end_ts = EXCLUDED.end_ts`,
        [
          h.aksId,
          h.currency,
          recs.map((r) => r.merchantId),
          recs.map((r) => r.editionId),
          recs.map((r) => r.regionId),
          recs.map((r) => r.price),
          recs.map((r) => r.start),
          recs.map((r) => r.end),
        ],
      );
    }
  });
}

export async function handleAksHistory(deps: HandlerDeps, p: JobPayloads["aks_history"]): Promise<void> {
  const history = await deps.aks.getPriceHistory(p.aksId, p.currency);
  await saveAksHistory(deps.db, history);
}

export async function handleAksCatalogRefresh(deps: HandlerDeps): Promise<void> {
  const entries = dedupeCatalog(await deps.aks.getCatalog());
  if (entries.length === 0) throw new Error("AKS catalog came back empty");
  await withTx(deps.db, async (c) => {
    const CHUNK = 20000;
    for (let i = 0; i < entries.length; i += CHUNK) {
      const part = entries.slice(i, i + CHUNK);
      await c.query(
        `INSERT INTO aks_catalog (id, name) SELECT * FROM unnest($1::int[], $2::text[])
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
        [part.map((e) => e.id), part.map((e) => e.name)],
      );
    }
    await c.query(
      `INSERT INTO catalog_meta (id, refreshed_at, entry_count) VALUES (true, now(), $1)
       ON CONFLICT (id) DO UPDATE SET refreshed_at = now(), entry_count = EXCLUDED.entry_count`,
      [entries.length],
    );
  });
}

export const handlers: { [K in JobKind]: (deps: HandlerDeps, payload: JobPayloads[K]) => Promise<void> } = {
  aks_history: handleAksHistory,
  aks_catalog_refresh: handleAksCatalogRefresh,
};

export function runJob(deps: HandlerDeps, job: Job): Promise<void> {
  const handler = handlers[job.kind] as (d: HandlerDeps, p: unknown) => Promise<void>;
  return handler(deps, job.payload);
}
