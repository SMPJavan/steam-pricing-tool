import type { NextRequest } from "next/server";
import { z } from "zod";
import { errorResponse, json } from "@/lib/api";
import { getServices } from "@/lib/services";

export const dynamic = "force-dynamic";

const Body = z.object({ input: z.string().trim().min(1).max(200) });

export async function POST(req: NextRequest) {
  try {
    const { input } = Body.parse(await req.json().catch(() => ({})));
    const result = await (await getServices()).resolveProfile(input);
    return json(result);
  } catch (err) {
    return errorResponse(err);
  }
}
