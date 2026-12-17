import type { NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse, json } from "@/lib/api";
import { getServices } from "@/lib/services";

export const dynamic = "force-dynamic";

const Query = z.object({
  q: z.string().trim().min(2).max(100),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export async function GET(req: NextRequest) {
  try {
    const q = Query.parse(Object.fromEntries(req.nextUrl.searchParams));
    const results = await (await getServices()).searchAksCatalog(q.q, q.limit ?? 20);
    return json({ results });
  } catch (err) {
    return errorResponse(err);
  }
}
