// Composition root for the service layer. Tests call setServiceDeps() with fakes;
// real source clients are imported lazily so nothing hits the network at import time.
import type pg from "pg";
import { config } from "@/config";
import { getPool } from "@/db/client";
import type { AksApi, ItadApi, SteamApi } from "@/domain/ports";

export interface ServiceDeps {
  db: pg.Pool;
  steam: SteamApi;
  /** null when ITAD_API_KEY is not configured: Steam prices are then unavailable. */
  itad: ItadApi | null;
  now: () => Date;
}

// Kept on globalThis: Next bundles each route separately, and every route must share one
// set of clients (notably the ITAD rate limiter).
const store = globalThis as { __sptServiceDeps?: ServiceDeps | Promise<ServiceDeps> | null };

export function setServiceDeps(d: ServiceDeps | null): void {
  store.__sptServiceDeps = d;
}

export function getServiceDeps(): Promise<ServiceDeps> {
  return Promise.resolve((store.__sptServiceDeps ??= createDefaultDeps()));
}

async function createDefaultDeps(): Promise<ServiceDeps> {
  const [{ createSteamApi }, { createItadApi }] = await Promise.all([
    import("@/sources/steam"),
    import("@/sources/itad"),
  ]);
  return {
    db: getPool(),
    steam: createSteamApi({ apiKey: config.steamApiKey }),
    itad: config.itadApiKey ? createItadApi({ apiKey: config.itadApiKey }) : null,
    now: () => new Date(),
  };
}

export async function createAksApi(): Promise<AksApi> {
  const { createAksApi } = await import("@/sources/aks");
  return createAksApi({ throttleMs: config.aksThrottleMs });
}
