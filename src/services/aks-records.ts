// Stored AKS history: one item per game and currency.
import type { Item } from "@/db/dynamo";
import type { AksHistory } from "@/domain/types";

/** [merchantId, editionId, regionId, price, start ISO, end ISO | null] */
export type StoredAksRecord = [number, string, string, number, string, string | null];

export interface AksRecordItem extends Item {
  editions: AksHistory["editions"];
  regions: AksHistory["regions"];
  merchants: AksHistory["merchants"];
  fetchedAt: string;
  /** gzipped StoredAksRecord[] (Loaded + AKS's Steam merchant only), oldest first. */
  records: Uint8Array;
}

export const aksKey = (aksId: number, currency: string) => `${aksId}#${currency}`;

/** AllKeyShop's id for the official Steam store (varies per game), or null if it doesn't list Steam. */
export const aksSteamMerchantId = (merchants: AksHistory["merchants"]) =>
  Object.values(merchants).find((m) => m.name.trim().toLowerCase() === "steam")?.id ?? null;
