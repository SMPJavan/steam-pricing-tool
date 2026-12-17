import type { SourceName } from "./types";

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export const isStale = (at: Date | null | undefined, maxAgeMs: number, now: Date) =>
  !at || now.getTime() - at.getTime() > maxAgeMs;

export const steamLinks = (appid: number) => ({
  steam: `https://store.steampowered.com/app/${appid}`,
  steamdb: `https://steamdb.info/app/${appid}/`,
});

const ASSET_BASE = "https://shared.steamstatic.com/store_item_assets/steam/apps";

/** Stored image URL, else Steam's legacy unhashed path (works for most older apps). */
export const steamImages = (appid: number, app?: { capsuleUrl: string | null; headerUrl: string | null }) => ({
  capsule: app?.capsuleUrl ?? `${ASSET_BASE}/${appid}/capsule_231x87.jpg`,
  header: app?.headerUrl ?? `${ASSET_BASE}/${appid}/header.jpg`,
});

export function chunk<T>(xs: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += size) out.push(xs.slice(i, i + size));
  return out;
}

/** Run `fn` over items with bounded concurrency. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

const SOURCE_ORDER: SourceName[] = ["steam", "itad", "aks"];

/** Collects sources whose fetch failed during one request (the service fell back to cache). */
export type SourceErrors = Set<SourceName>;

export const sortSourceErrors = (errors: SourceErrors): SourceName[] => SOURCE_ORDER.filter((s) => errors.has(s));
