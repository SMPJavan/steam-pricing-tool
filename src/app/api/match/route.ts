import type { NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse, json } from "@/lib/api";
import { getServices } from "@/lib/services";

export const dynamic = "force-dynamic";

const Body = z.object({
  appid: z.number().int().positive(),
  aksId: z.number().int().positive().nullable(),
});

export async function POST(req: NextRequest) {
  try {
    const { appid, aksId } = Body.parse(await req.json().catch(() => ({})));
    await (await getServices()).setManualMatch(appid, aksId);
    return json({ ok: true });
  } catch (err) {
    return errorResponse(err);
  }
}
