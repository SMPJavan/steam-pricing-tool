import type { NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse, json, requestRegion } from "@/lib/api";
import { getServices } from "@/lib/services";

export const dynamic = "force-dynamic";

const Query = z.object({ q: z.string().max(100) });

/** Steam store search for the header search box: any game, wishlisted or not. */
export async function GET(req: NextRequest) {
  try {
    const { q } = Query.parse(Object.fromEntries(req.nextUrl.searchParams));
    const { region } = await requestRegion(req);
    const results = await (await getServices()).searchGames(q, region);
    return json({ region, results });
  } catch (err) {
    return errorResponse(err);
  }
}
