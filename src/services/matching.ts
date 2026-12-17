// Steam appid -> AKS id. Precedence: manual override > stored auto match > fresh auto match.
import { batchDelete, batchGet, batchPut, getItem, ungz, type Db, type Item } from "@/db/dynamo";
import { buildCatalogIndex, matchGame, type CatalogIndex } from "@/domain/matching";
import type { GameMatch, MatchConfidence } from "@/domain/types";
import { ensureCatalogFresh } from "@/jobs/runner";

let cached: { refreshedAt: number; index: CatalogIndex } | null = null;

export async function catalogRefreshedAt(db: Db): Promise<Date | null> {
  const meta = await getItem<Item & { refreshedAt: string }>(db, "meta", "catalog");
  return meta ? new Date(meta.refreshedAt) : null;
}

/** In-memory catalog index, rebuilt when the catalog is refreshed. Null (and a refresh is enqueued) when empty. */
export async function getCatalogIndex(db: Db): Promise<CatalogIndex | null> {
  await ensureCatalogFresh(db);
  const meta = await getItem<Item & { refreshedAt: string; chunks: number }>(db, "meta", "catalog");
  if (!meta) return null;
  const refreshedAt = Date.parse(meta.refreshedAt);
  if (cached?.refreshedAt !== refreshedAt) {
    const keys = Array.from({ length: meta.chunks }, (_, i) => String(i));
    const chunks = await batchGet<Item & { data: Uint8Array }>(db, "catalog", keys);
    const entries = keys.flatMap((k) =>
      ungz<[number, string][]>(chunks.get(k)?.data, []).map(([id, name]) => ({ id, name })),
    );
    cached = { refreshedAt, index: buildCatalogIndex(entries) };
  }
  return cached.index;
}

export function clearCatalogCache(): void {
  cached = null;
}

interface StoredMatch {
  match: GameMatch | null;
  updatedAt: Date;
}

interface MatchRecord extends Item {
  /** null = auto matching found nothing. */
  aksId: number | null;
  aksName: string | null;
  confidence: MatchConfidence | null;
  score: number | null;
  updatedAt: string;
}

const toMatch = (r: MatchRecord): GameMatch | null =>
  r.aksId == null ? null : { aksId: r.aksId, aksName: r.aksName ?? "", confidence: r.confidence!, score: r.score ?? 0 };

export async function loadStoredMatches(db: Db, appids: number[]): Promise<Map<number, StoredMatch>> {
  const rows = await batchGet<MatchRecord>(db, "game_matches", appids.map(String));
  return new Map([...rows.values()].map((r) => [Number(r.pk), { match: toMatch(r), updatedAt: new Date(r.updatedAt) }]));
}

export interface MatchResult {
  matches: Map<number, GameMatch | null>;
  /** False when the catalog isn't loaded yet, so unmatched apps may still match later. */
  catalogReady: boolean;
}

/**
 * Resolve matches for apps with known names. Auto matches are computed for apps never matched,
 * and re-tried for unmatched apps when the catalog has been refreshed since.
 */
export async function resolveMatches(db: Db, apps: { appid: number; name: string }[]): Promise<MatchResult> {
  const stored = await loadStoredMatches(db, apps.map((a) => a.appid));
  const matches = new Map<number, GameMatch | null>();
  const todo: { appid: number; name: string }[] = [];
  const refreshedAt = await catalogRefreshedAt(db);
  for (const a of apps) {
    const s = stored.get(a.appid);
    if (s && (s.match || (refreshedAt && s.updatedAt >= refreshedAt))) matches.set(a.appid, s.match);
    else todo.push(a);
  }
  if (!todo.length) return { matches, catalogReady: true };
  const index = await getCatalogIndex(db);
  if (!index) {
    for (const a of todo) matches.set(a.appid, null);
    return { matches, catalogReady: false };
  }
  const found = todo.map((a) => ({ appid: a.appid, m: matchGame(a.name, index) }));
  // Manual overrides always resolve above (they have a match), so todo never overwrites one.
  const at = new Date().toISOString();
  await batchPut(
    db,
    "game_matches",
    found.map((f) => ({
      pk: String(f.appid),
      aksId: f.m?.aksId ?? null,
      aksName: f.m?.aksName ?? null,
      confidence: f.m?.confidence ?? null,
      score: f.m?.score ?? null,
      updatedAt: at,
    })),
  );
  for (const f of found) matches.set(f.appid, f.m);
  return { matches, catalogReady: true };
}

/** Store (or clear, with aksId null) a manual override. Returns the stored match. */
export async function storeManualMatch(db: Db, appid: number, aksId: number | null): Promise<GameMatch | null> {
  if (aksId == null) {
    const r = (await batchGet<MatchRecord>(db, "game_matches", [String(appid)])).get(String(appid));
    if (r?.confidence === "manual") await batchDelete(db, "game_matches", [String(appid)]);
    return null;
  }
  const index = await getCatalogIndex(db);
  const aksName = index?.entries.find((e) => e.id === aksId)?.name ?? "";
  await batchPut(db, "game_matches", [
    { pk: String(appid), aksId, aksName, confidence: "manual", score: 1, updatedAt: new Date().toISOString() },
  ]);
  return { aksId, aksName, confidence: "manual", score: 1 };
}
