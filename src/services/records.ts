// Stored Steam price records shared by the ITAD cache and our own snapshots.
import { batchGet, ungz, type Db, type Item } from "@/db/dynamo";
import type { ItadPriceEvent } from "@/domain/types";

/** Compact stored price event: [timestamp ISO, price, regular, cut] (prices null = not sold then). */
export type StoredEvent = [string, number | null, number | null, number | null];

export const toStored = (e: { timestamp: string; price: number | null; regular: number | null; cut: number | null }): StoredEvent => [
  new Date(e.timestamp).toISOString(),
  e.price,
  e.regular,
  e.cut == null ? null : Math.round(e.cut),
];

export const itadKey = (itadId: string, country: string) => `${itadId}#${country}`;
export const appKey = (appid: number, country: string) => `${appid}#${country}`;

/** ITAD's Steam data for a game in a country: current price and Steam-shop history (all shops: itad_history). */
export interface ItadSteamRecord extends Item {
  currentFetchedAt?: string;
  /** Steam's current price per ITAD, null when ITAD lists no Steam deal. */
  current?: { price: number; regular: number; cut: number } | null;
  historyFetchedAt?: string;
  /** gzipped StoredEvent[] of the Steam shop, oldest first. */
  steam?: Uint8Array;
  currency?: string;
}

/** Our own Steam checks for an app in a country, plus the change points they found. */
export interface SnapshotRecord extends Item {
  checkedAt: string;
  /** False: Steam's own package couldn't be identified, so the check says nothing about the price. */
  observed: boolean;
  /** When the discount seen at the last check ends. */
  saleEndsAt: string | null;
  currency: string;
  events: StoredEvent[];
}

export async function loadItadSteam(db: Db, itadIds: string[], country: string): Promise<Map<string, ItadSteamRecord>> {
  const rows = await batchGet<ItadSteamRecord>(db, "itad_steam", itadIds.map((id) => itadKey(id, country)));
  return new Map([...rows.values()].map((r) => [r.pk.slice(0, r.pk.lastIndexOf("#")), r]));
}

export async function loadSnapshots(db: Db, appids: number[], country: string): Promise<Map<number, SnapshotRecord>> {
  const rows = await batchGet<SnapshotRecord>(db, "steam_prices", appids.map((id) => appKey(id, country)));
  return new Map([...rows.values()].map((r) => [Number(r.pk.slice(0, r.pk.indexOf("#"))), r]));
}

export const steamEvents = (r: ItadSteamRecord | undefined): StoredEvent[] => ungz<StoredEvent[]>(r?.steam, []);

/** Stored events as ITAD-shaped Steam events. */
export const asItadEvents = (events: StoredEvent[], shop: { id: number; name: string }, currency: string): ItadPriceEvent[] =>
  events.map(([timestamp, price, regular, cut]) => ({
    timestamp,
    shopId: shop.id,
    shopName: shop.name,
    price,
    regular,
    cut,
    currency,
  }));
