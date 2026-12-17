// Server-only: picks the real service layer or the in-memory mock (MOCK_DATA=1).
// Dynamic imports keep pg out of the mock code path at runtime.
import type * as RealServices from "@/services";

export type Services = Pick<
  typeof RealServices,
  | "resolveProfile"
  | "getOverview"
  | "getGameDetail"
  | "searchGames"
  | "searchAksCatalog"
  | "setManualMatch"
  | "getProfileCountry"
>;

export const isMockMode = (): boolean => process.env.MOCK_DATA === "1";

export async function getServices(): Promise<Services> {
  if (isMockMode()) return import("./mock-services");
  return import("@/services");
}
