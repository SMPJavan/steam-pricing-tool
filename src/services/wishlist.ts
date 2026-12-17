import { batchGet, batchPut, date, getItem, iso, putItem, scanAll, updateItem, type Db, type Item } from "@/db/dynamo";
import type { AppInfo, Region, SteamReview } from "@/domain/types";
import type { ServiceDeps } from "./deps";
import { DAY, isStale, type SourceErrors } from "./util";

export const WISHLIST_MAX_AGE = 6 * 3_600_000;
const APP_INFO_MAX_AGE = 7 * DAY;

export interface WishlistState {
  status: "ok" | "private";
  fetchedAt: Date;
}

interface StoredItem {
  appid: number;
  priority: number;
  dateAdded: string | null;
  /** Still tracked, hidden from view. */
  removedAt: string | null;
}

/** One item per wishlist: status, items, and the region it was last viewed in (for the daily refresh). */
interface WishlistRecord extends Item {
  status: "ok" | "private";
  fetchedAt: string;
  items?: StoredItem[];
  region?: Region;
}

export async function getWishlistState(db: Db, steamId: string): Promise<WishlistState | null> {
  const r = await getItem<WishlistRecord>(db, "wishlists", steamId);
  return r ? { status: r.status, fetchedAt: new Date(r.fetchedAt) } : null;
}

/** Fetch the wishlist from Steam and sync items (missing items are soft-removed). */
export async function refreshWishlist(deps: ServiceDeps, steamId: string): Promise<WishlistState> {
  const items = await deps.steam.getWishlist(steamId);
  const now = deps.now();
  const status = items === "private" ? "private" : "ok";
  if (items === "private") {
    await updateItem(deps.db, "wishlists", steamId, { status, fetchedAt: iso(now) });
    return { status, fetchedAt: now };
  }
  const prev = await getItem<WishlistRecord>(deps.db, "wishlists", steamId);
  const current = new Set(items.map((i) => i.appid));
  const merged: StoredItem[] = items.map((i) => ({
    appid: i.appid,
    priority: i.priority,
    dateAdded: new Date(i.dateAdded * 1000).toISOString(),
    removedAt: null,
  }));
  for (const old of prev?.items ?? []) {
    if (!current.has(old.appid)) merged.push({ ...old, removedAt: old.removedAt ?? iso(now) });
  }
  await putItem(deps.db, "wishlists", { ...prev, pk: steamId, status, fetchedAt: iso(now)!, items: merged });
  return { status, fetchedAt: now };
}

/** Wishlisted (not removed) items, by priority. */
export async function loadWishlistItems(db: Db, steamId: string): Promise<{ appid: number; priority: number }[]> {
  const r = await getItem<WishlistRecord>(db, "wishlists", steamId);
  return (r?.items ?? [])
    .filter((i) => !i.removedAt)
    .map((i) => ({ appid: i.appid, priority: i.priority }))
    .sort((a, b) => a.priority - b.priority || a.appid - b.appid);
}

export async function markWishlistRegion(db: Db, steamId: string, region: Region): Promise<void> {
  await updateItem(db, "wishlists", steamId, { region });
}

/** Stored public wishlists with the region they were last viewed in (the daily refresh covers these). */
export async function wishlistsToRefresh(db: Db): Promise<{ steamId: string; region: Region }[]> {
  return (await scanAll<WishlistRecord>(db, "wishlists"))
    .filter((r) => r.status === "ok" && r.region)
    .map((r) => ({ steamId: r.pk, region: r.region! }));
}

interface AppRecord extends Item {
  appid: number;
  name: string;
  type: string;
  isFree: boolean;
  isReleased: boolean;
  /** '' = looked up, no assets; absent = not fetched yet (refetched once). */
  capsuleUrl?: string;
  headerUrl?: string;
  review: SteamReview | null;
  releaseDate: string | null;
  leftEarlyAccess: boolean;
  updatedAt: string;
}

/** Fetch app info for apps never seen, older than a week, or never looked up for images. Failures keep cached rows. */
export async function ensureApps(
  deps: ServiceDeps,
  appids: number[],
  country: string,
  errors?: SourceErrors,
): Promise<void> {
  if (!appids.length) return;
  const known = await batchGet<AppRecord>(deps.db, "apps", appids.map(String));
  const now = deps.now();
  const todo = appids.filter((id) => {
    const r = known.get(String(id));
    return !r || r.capsuleUrl == null || isStale(date(r.updatedAt), APP_INFO_MAX_AGE, now);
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
  const returned = new Set(infos.map((a) => a.appid));
  const missing = todo
    .map((id) => known.get(String(id)))
    .filter((r): r is AppRecord => !!r && r.capsuleUrl == null && !returned.has(r.appid));
  if (missing.length) await batchPut(deps.db, "apps", missing.map((r) => ({ ...r, capsuleUrl: "", headerUrl: r.headerUrl ?? "" })));
}

export async function upsertApps(db: Db, infos: AppInfo[], now: Date): Promise<void> {
  await batchPut(
    db,
    "apps",
    infos.map(
      (a): AppRecord => ({
        pk: String(a.appid),
        appid: a.appid,
        name: a.name,
        type: a.type,
        isFree: a.isFree,
        isReleased: a.isReleased,
        capsuleUrl: a.capsuleUrl ?? "",
        headerUrl: a.headerUrl ?? "",
        review: a.review,
        releaseDate: a.releaseDate,
        leftEarlyAccess: a.leftEarlyAccess,
        updatedAt: now.toISOString(),
      }),
    ),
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

export async function loadApps(db: Db, appids: number[]): Promise<Map<number, AppRow>> {
  const rows = await batchGet<AppRecord>(db, "apps", appids.map(String));
  return new Map(
    [...rows.values()].map((r) => [
      r.appid,
      {
        appid: r.appid,
        name: r.name,
        isFree: r.isFree,
        isReleased: r.isReleased,
        releaseDate: r.releaseDate ?? null,
        leftEarlyAccess: r.leftEarlyAccess ?? false,
        capsuleUrl: r.capsuleUrl || null,
        headerUrl: r.headerUrl || null,
        review: r.review ?? null,
      },
    ]),
  );
}
