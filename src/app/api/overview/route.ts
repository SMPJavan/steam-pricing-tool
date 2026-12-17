import type { NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse, json, requestRegion, steamIdSchema } from "@/lib/api";
import { getServices } from "@/lib/services";

export const dynamic = "force-dynamic";

const Query = z.object({
  steamId: z.string().regex(steamIdSchema, "steamId must be a SteamID64"),
  refresh: z.enum(["0", "1", "true", "false"]).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const q = Query.parse(Object.fromEntries(req.nextUrl.searchParams));
    const { region } = await requestRegion(req, q.steamId);
    const refresh = q.refresh === "1" || q.refresh === "true";
    const overview = await (await getServices()).getOverview(q.steamId, region, { refresh });
    return json(overview);
  } catch (err) {
    return errorResponse(err);
  }
}
