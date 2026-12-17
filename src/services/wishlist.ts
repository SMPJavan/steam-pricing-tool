import { withTx, type Queryable } from "@/db/client";
import type { AppInfo, SteamReview } from "@/domain/types";
import type { ServiceDeps } from "./deps";
import { DAY, isStale, type SourceErrors } from "./util";

export const WISHLIST_MAX_AGE = 6 * 3_600_000;
const APP_INFO_MAX_AGE = 7 * DAY;

export interface WishlistState {
  status: "ok" | "private";
  fetchedAt: Date;
}

export async function getWishlistState(db: Queryable, steamId: string): Promise<WishlistState | null> {
  const { rows } = await db.query("SELECT status, fetched_at FROM wishlists WHERE steam_id = $1", [steamId]);
  return rows[0] ? { status: rows[0].status, fetchedAt: rows[0].fetched_at } : null;
}

/** Fetch the wishlist from Steam and sync items (missing items are soft-removed). */
export async function refreshWishlist(deps: ServiceDeps, steamId: string): Promise<WishlistState> {
  const items = await deps.steam.getWishlist(steamId);
  const now = deps.now();
  const status = items === "private" ? "private" : "ok";
  await withTx(deps.db, async (c) => {
    await c.query(
      `INSERT INTO wishlists (steam_id, status, fetched_at) VALUES ($1, $2, $3)
       ON CONFLICT (steam_id) DO UPDATE SET status = EXCLUDED.status, fetched_at = EXCLUDED.fetched_at`,
      [steamId, status, now],
    );
    if (items === "private") return;
    await c.query(
      `INSERT INTO wishlist_items (steam_id, appid, priority, date_added, removed_at)
       SELECT $1, * , NULL::timestamptz FROM unnest($2::int[], $3::int[], $4::timestamptz[])
       ON CONFLICT (steam_id, appid) DO UPDATE SET
         priority = EXCLUDED.priority, date_added = EXCLUDED.date_added, removed_at = NULL`,
      [steamId, items.map((i) => i.appid), items.map((i) => i.priority), items.map((i) => new Date(i.dateAdded * 1000))],
    );
    await c.query(
      `UPDATE wishlist_items SET removed_at = $3
       WHERE steam_id = $1 AND removed_at IS NULL AND NOT (appid = ANY($2::int[]))`,
      [steamId, items.map((i) => i.appid), now],
    );
  });
  return { status, fetchedAt: now };
}

/**
 * Fetch app info for apps never seen, older than a week, or cached before images were stored
 * (capsule_url NULL). Failures keep cached rows.
 */
export async function ensureApps(
  deps: ServiceDeps,
  appids: number[],
  country: string,
  errors?: SourceErrors,
): Promise<void> {
  if (!appids.length) return;
  const { rows } = await deps.db.query<{ appid: number; updated_at: Date; no_images: boolean }>(
    "SELECT appid, updated_at, capsule_url IS NULL AS no_images FROM apps WHERE appid = ANY($1)",
    [appids],
  );
  const known = new Map(rows.map((r) => [r.appid, r]));
  const now = deps.now();
  const todo = appids.filter((id) => {
    const r = known.get(id);
    return !r || r.no_images || isStale(r.updated_at, APP_INFO_MAX_AGE, now);
  });
  if (!todo.length) return;
  let infos: AppInfo[];
  try {
    infos = await deps.steam.getAppInfo(todo, country);
  } catch (e) {
    console.error("[services] getAppInfo failed:", e);
    errors?.add("steam");
    return;
  }
  await upsertApps(deps.db, infos, now);
  // Cached apps Steam no longer returned: mark images as looked up so they aren't refetched every request.
  await deps.db.query(
    "UPDATE apps SET capsule_url = '', header_url = COALESCE(header_url, '') WHERE appid = ANY($1) AND capsule_url IS NULL",
    [todo],
  );
}

export async function upsertApps(db: Queryable, infos: AppInfo[], now: Date): Promise<void> {
  if (!infos.length) return;
  await db.query(
    `INSERT INTO apps (appid, name, type, is_free, is_released, capsule_url, header_url,
                       review_label, review_pct, review_count, release_date, left_early_access, updated_at)
     SELECT *, $13::timestamptz
     FROM unnest($1::int[], $2::text[], $3::text[], $4::bool[], $5::bool[], $6::text[], $7::text[],
                 $8::text[], $9::int[], $10::int[], $11::date[], $12::bool[])
     ON CONFLICT (appid) DO UPDATE SET name = EXCLUDED.name, type = EXCLUDED.type,
       is_free = EXCLUDED.is_free, is_released = EXCLUDED.is_released,
       capsule_url = EXCLUDED.capsule_url, header_url = EXCLUDED.header_url,
       review_label = EXCLUDED.review_label, review_pct = EXCLUDED.review_pct,
       review_count = EXCLUDED.review_count, release_date = EXCLUDED.release_date,
       left_early_access = EXCLUDED.left_early_access,
       updated_at = EXCLUDED.updated_at`,
    [
      infos.map((a) => a.appid),
      infos.map((a) => a.name),
      infos.map((a) => a.type),
      infos.map((a) => a.isFree),
      infos.map((a) => a.isReleased),
      // '' = looked up, no assets (NULL means not fetched yet; see ensureApps).
      infos.map((a) => a.capsuleUrl ?? ""),
      infos.map((a) => a.headerUrl ?? ""),
      infos.map((a) => a.review?.label ?? null),
      infos.map((a) => a.review?.percent ?? null),
      infos.map((a) => a.review?.count ?? null),
      infos.map((a) => a.releaseDate),
      infos.map((a) => a.leftEarlyAccess),
      now,
    ],
  );
}

export interface AppRow {
  appid: number;
  name: string | null;
  isFree: boolean;
  isReleased: boolean;
  /** YYYY-MM-DD, null when unknown. */
  releaseDate: string | null;
  /** See AppInfo.leftEarlyAccess. */
  leftEarlyAccess: boolean;
  capsuleUrl: string | null;
  headerUrl: string | null;
  review: SteamReview | null;
}

export async function loadApps(db: Queryable, appids: number[]): Promise<Map<number, AppRow>> {
  const { rows } = await db.query(
    `SELECT appid, name, is_free, is_released, to_char(release_date, 'YYYY-MM-DD') AS release_date, left_early_access,
            capsule_url, header_url, review_label, review_pct, review_count
     FROM apps WHERE appid = ANY($1)`,
    [appids],
  );
  return new Map(
    rows.map((r) => [
      r.appid,
      {
        appid: r.appid,
        name: r.name,
        isFree: r.is_free,
        isReleased: r.is_released,
        releaseDate: r.release_date,
        leftEarlyAccess: r.left_early_access,
        capsuleUrl: r.capsule_url || null,
        headerUrl: r.header_url || null,
        review: r.review_label ? { label: r.review_label, percent: r.review_pct, count: r.review_count } : null,
      },
    ]),
  );
}
