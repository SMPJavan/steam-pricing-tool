// Steam appid -> AKS id. Precedence: manual override > stored auto match > fresh auto match.
import type pg from "pg";
import type { Queryable } from "@/db/client";
import { buildCatalogIndex, matchGame, type CatalogIndex } from "@/domain/matching";
import type { GameMatch, MatchConfidence } from "@/domain/types";
import { ensureCatalogFresh } from "@/jobs/runner";

let cached: { refreshedAt: number; index: CatalogIndex } | null = null;

export async function catalogRefreshedAt(db: Queryable): Promise<Date | null> {
  const { rows } = await db.query("SELECT refreshed_at FROM catalog_meta");
  return rows[0]?.refreshed_at ?? null;
}

/** In-memory catalog index, rebuilt when the catalog is refreshed. Null (and a refresh is enqueued) when empty. */
export async function getCatalogIndex(db: pg.Pool): Promise<CatalogIndex | null> {
  await ensureCatalogFresh(db);
  const refreshedAt = await catalogRefreshedAt(db);
  if (!refreshedAt) return null;
  if (cached?.refreshedAt !== refreshedAt.getTime()) {
    const { rows } = await db.query<{ id: number; name: string }>("SELECT id, name FROM aks_catalog");
    cached = { refreshedAt: refreshedAt.getTime(), index: buildCatalogIndex(rows) };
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

const toMatch = (r: { aks_id: number | null; aks_name: string | null; confidence: string | null; score: number | null }) =>
  r.aks_id == null
    ? null
    : { aksId: r.aks_id, aksName: r.aks_name ?? "", confidence: r.confidence as MatchConfidence, score: r.score ?? 0 };

export async function loadStoredMatches(db: Queryable, appids: number[]): Promise<Map<number, StoredMatch>> {
  const { rows } = await db.query(
    "SELECT appid, aks_id, aks_name, confidence, score, updated_at FROM game_matches WHERE appid = ANY($1)",
    [appids],
  );
  return new Map(rows.map((r) => [r.appid, { match: toMatch(r), updatedAt: r.updated_at }]));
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
export async function resolveMatches(db: pg.Pool, apps: { appid: number; name: string }[]): Promise<MatchResult> {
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
  await db.query(
    `INSERT INTO game_matches (appid, aks_id, aks_name, confidence, score, updated_at)
     SELECT *, now() FROM unnest($1::int[], $2::int[], $3::text[], $4::text[], $5::real[])
     ON CONFLICT (appid) DO UPDATE SET aks_id = EXCLUDED.aks_id, aks_name = EXCLUDED.aks_name,
       confidence = EXCLUDED.confidence, score = EXCLUDED.score, updated_at = EXCLUDED.updated_at
     WHERE game_matches.confidence IS DISTINCT FROM 'manual'`,
    [
      found.map((f) => f.appid),
      found.map((f) => f.m?.aksId ?? null),
      found.map((f) => f.m?.aksName ?? null),
      found.map((f) => f.m?.confidence ?? null),
      found.map((f) => f.m?.score ?? null),
    ],
  );
  for (const f of found) matches.set(f.appid, f.m);
  return { matches, catalogReady: true };
}

/** Store (or clear, with aksId null) a manual override. Returns the stored match. */
export async function storeManualMatch(db: Queryable, appid: number, aksId: number | null): Promise<GameMatch | null> {
  if (aksId == null) {
    await db.query("DELETE FROM game_matches WHERE appid = $1 AND confidence = 'manual'", [appid]);
    return null;
  }
  const { rows } = await db.query<{ name: string }>("SELECT name FROM aks_catalog WHERE id = $1", [aksId]);
  const aksName = rows[0]?.name ?? "";
  await db.query(
    `INSERT INTO game_matches (appid, aks_id, aks_name, confidence, score, updated_at)
     VALUES ($1, $2, $3, 'manual', 1, now())
     ON CONFLICT (appid) DO UPDATE SET aks_id = EXCLUDED.aks_id, aks_name = EXCLUDED.aks_name,
       confidence = 'manual', score = 1, updated_at = now()`,
    [appid, aksId, aksName],
  );
  return { aksId, aksName, confidence: "manual", score: 1 };
}
