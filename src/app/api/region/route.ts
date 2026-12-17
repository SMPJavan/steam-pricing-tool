import type { NextRequest } from "next/server";
import { z } from "zod";
import { DEFAULT_REGION, resolveRegion, SUPPORTED_COUNTRIES } from "@/domain/regions";
import { errorResponse, json, requestRegion, steamIdSchema } from "@/lib/api";
import { normaliseCountry, REGION_COOKIE } from "@/lib/region";

export const dynamic = "force-dynamic";

const ONE_YEAR = 60 * 60 * 24 * 365;

const supported = () =>
  Object.entries(SUPPORTED_COUNTRIES)
    .map(([country, currency]) => ({ country, currency }))
    .sort((a, b) => a.country.localeCompare(b.country));

export async function GET(req: NextRequest) {
  try {
    const steamId = req.nextUrl.searchParams.get("steamId");
    const { region, source } = await requestRegion(req, steamId && steamIdSchema.test(steamId) ? steamId : undefined);
    return json({ region, source, default: DEFAULT_REGION, supported: supported() });
  } catch (err) {
    return errorResponse(err);
  }
}

const Body = z.object({
  // null clears the override (back to automatic detection)
  country: z
    .string()
    .nullable()
    .refine((c) => c === null || normaliseCountry(c) !== null, "country must be an ISO 3166-1 alpha-2 code"),
});

export async function POST(req: NextRequest) {
  try {
    const { country } = Body.parse(await req.json().catch(() => ({})));
    if (country === null) {
      const res = json({ ok: true, region: null });
      res.cookies.delete(REGION_COOKIE);
      return res;
    }
    const region = resolveRegion(normaliseCountry(country));
    const res = json({ ok: true, region });
    res.cookies.set(REGION_COOKIE, region.country, { path: "/", maxAge: ONE_YEAR, sameSite: "lax" });
    return res;
  } catch (err) {
    return errorResponse(err);
  }
}
