// Server helper: region for an incoming request (cookie > IP > Steam profile > Accept-Language > default).
import type { Region } from "@/domain/types";
import { detectRegion, needsProfileCountry, type HeaderLike, type RegionSource } from "./region";
import { getServices } from "./services";

export async function regionForRequest(
  input: { cookie?: string | null; headers: HeaderLike },
  steamId?: string,
): Promise<{ region: Region; source: RegionSource }> {
  let profileCountry: string | null = null;
  if (steamId && needsProfileCountry(input)) {
    try {
      profileCountry = await (await getServices()).getProfileCountry(steamId);
    } catch {
      profileCountry = null;
    }
  }
  return detectRegion({ ...input, profileCountry });
}
