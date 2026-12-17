import type { NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse, json, requestRegion, steamIdSchema } from "@/lib/api";
import { getServices } from "@/lib/services";

export const dynamic = "force-dynamic";

const Query = z.object({
  appid: z.coerce.number().int().positive(),
  edition: z.string().trim().min(1).max(32).optional(),
  // Optional: lets region detection fall back to the viewer's Steam profile country.
  steamId: z.string().regex(steamIdSchema).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const q = Query.parse(Object.fromEntries(req.nextUrl.searchParams));
    const { region } = await requestRegion(req, q.steamId);
    const detail = await (await getServices()).getGameDetail(q.appid, region, q.edition);
    return json(detail);
  } catch (err) {
    return errorResponse(err);
  }
}
