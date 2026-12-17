// Job handlers: plain functions of (deps, payload) so they can run in the worker,
// the sync CLI, or a future Lambda.
import { gzipSync } from "node:zlib";
import { batchDelete, getItem, gz, putItem, ungz, type Db, type Item } from "@/db/dynamo";
import type { AksApi } from "@/domain/ports";
import { AKS_LOADED_MERCHANT_ID, type AksCatalogEntry, type AksHistory, type AksRecord } from "@/domain/types";
import { aksKey, aksSteamMerchantId, type AksRecordItem, type StoredAksRecord } from "@/services/aks-records";
import type { Job, JobKind, JobPayloads } from "./queue";

export interface HandlerDeps {
  db: Db;
  aks: AksApi;
}

/**
 * AKS can return several records for the same merchant/edition/region/start.
 * Keep the longest (open > later end), then cheapest.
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

/**
 * Store one game's AKS history (one item per game and currency). Only the merchants the app reads are kept: Loaded,
 * and AKS's official Steam merchant (approximate early Steam prices). Records merge into the stored ones by
 * merchant/edition/region/start, newest fetch winning, so records AKS stops returning are kept.
 */
export async function saveAksHistory(db: Db, h: AksHistory, now = new Date()): Promise<void> {
  const key = aksKey(h.aksId, h.currency);
  const keep = new Set([AKS_LOADED_MERCHANT_ID, aksSteamMerchantId(h.merchants)].filter((m) => m != null));
  const prev = await getItem<AksRecordItem>(db, "aks", key);
  const byKey = new Map<string, StoredAksRecord>();
  const recKey = (r: StoredAksRecord) => `${r[0]}|${r[1]}|${r[2]}|${Date.parse(r[4])}`;
  for (const r of ungz<StoredAksRecord[]>(prev?.records, [])) byKey.set(recKey(r), r);
  for (const r of dedupeAksRecords(h.records.filter((x) => keep.has(x.merchantId)))) {
    const s: StoredAksRecord = [r.merchantId, r.editionId, r.regionId, r.price, new Date(r.start).toISOString(), r.end && new Date(r.end).toISOString()];
    byKey.set(recKey(s), s);
  }
  const records = [...byKey.values()].sort((a, b) => a[4].localeCompare(b[4]));
  await putItem(db, "aks", {
    pk: key,
    editions: h.editions,
    regions: h.regions,
    merchants: h.merchants,
    fetchedAt: now.toISOString(),
    records: gz(records),
  });
}

export async function handleAksHistory(deps: HandlerDeps, p: JobPayloads["aks_history"]): Promise<void> {
  const history = await deps.aks.getPriceHistory(p.aksId, p.currency);
  await saveAksHistory(deps.db, history);
}

/** Largest gzipped catalog chunk (DynamoDB items max out at 400 KB). */
const MAX_CHUNK_BYTES = 350_000;

/** Split entries into gzipped chunks under MAX_CHUNK_BYTES (halving until each fits). */
export function catalogChunks(entries: AksCatalogEntry[]): Uint8Array[] {
  const rows = entries.map((e) => [e.id, e.name]);
  const pack = (part: unknown[][]): Uint8Array[] => {
    const bytes = gzipSync(JSON.stringify(part));
    if (bytes.length <= MAX_CHUNK_BYTES || part.length <= 1) return [bytes];
    const mid = Math.ceil(part.length / 2);
    return [...pack(part.slice(0, mid)), ...pack(part.slice(mid))];
  };
  return pack(rows);
}

export async function handleAksCatalogRefresh(deps: HandlerDeps): Promise<void> {
  const entries = dedupeCatalog(await deps.aks.getCatalog());
  if (entries.length === 0) throw new Error("AKS catalog came back empty");
  const chunks = catalogChunks(entries);
  const prev = await getItem<Item & { chunks: number }>(deps.db, "meta", "catalog");
  for (const [i, data] of chunks.entries()) await putItem(deps.db, "catalog", { pk: String(i), data });
  await putItem(deps.db, "meta", {
    pk: "catalog",
    refreshedAt: new Date().toISOString(),
    entryCount: entries.length,
    chunks: chunks.length,
  });
  const stale = Array.from({ length: Math.max(0, (prev?.chunks ?? 0) - chunks.length) }, (_, i) => String(chunks.length + i));
  if (stale.length) await batchDelete(deps.db, "catalog", stale);
}

export const handlers: { [K in JobKind]: (deps: HandlerDeps, payload: JobPayloads[K]) => Promise<void> } = {
  aks_history: handleAksHistory,
  aks_catalog_refresh: handleAksCatalogRefresh,
};

export function runJob(deps: HandlerDeps, job: Job): Promise<void> {
  const handler = handlers[job.kind] as (d: HandlerDeps, p: unknown) => Promise<void>;
  return handler(deps, job.payload);
}
