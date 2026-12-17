// The whole /api surface as one Request -> Response function: served by Next in dev (app/api/[...path]) and by the
// API Lambda in AWS. With the password gate on, every route except /api/login needs a valid session cookie.
import { z } from "zod";
import { config } from "@/config";
import { DEFAULT_REGION, resolveRegion, SUPPORTED_COUNTRIES } from "@/domain/regions";
import { errorResponse, json, readCookie, requestRegion, setCookie, steamIdSchema } from "@/lib/api";
import { createSession, SESSION_COOKIE, SESSION_MAX_AGE_S, verifyPassword, verifySession } from "@/lib/auth";
import { normaliseCountry, REGION_COOKIE } from "@/lib/region";
import { getServices } from "@/lib/services";
import { notifyWorker, type WorkerEvent } from "@/lib/worker-notify";

const ONE_YEAR = 60 * 60 * 24 * 365;

type Handler = (req: Request, url: URL) => Promise<Response>;

const params = (url: URL) => Object.fromEntries(url.searchParams);
const body = (req: Request) => req.json().catch(() => ({}));
const secure = (req: Request) => new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";

/** After the response is built: hand background work (fetches, AKS jobs) to the worker, when there is one. */
async function after(res: Response, event: WorkerEvent): Promise<Response> {
  if (res.ok) await notifyWorker(event);
  return res;
}

const supported = () =>
  Object.entries(SUPPORTED_COUNTRIES)
    .map(([country, currency]) => ({ country, currency }))
    .sort((a, b) => a.country.localeCompare(b.country));

const routes: Record<string, Handler> = {
  "POST /api/login": async (req) => {
    const { password } = z.object({ password: z.string().min(1).max(200) }).parse(await body(req));
    if (!config.passwordHash || !config.cookieSecret || !verifyPassword(password, config.passwordHash)) {
      await new Promise((r) => setTimeout(r, 500)); // slow down guessing
      return json({ error: "invalid_password" }, { status: 401 });
    }
    const cookie = setCookie(SESSION_COOKIE, createSession(config.cookieSecret), {
      maxAge: SESSION_MAX_AGE_S,
      httpOnly: true,
      secure: secure(req),
    });
    return json({ ok: true }, { cookies: [cookie] });
  },

  "POST /api/logout": async (req) =>
    json({ ok: true }, { cookies: [setCookie(SESSION_COOKIE, "", { maxAge: 0, httpOnly: true, secure: secure(req) })] }),

  "GET /api/catalog": async (_req, url) => {
    const q = z
      .object({ q: z.string().trim().min(2).max(100), limit: z.coerce.number().int().min(1).max(50).optional() })
      .parse(params(url));
    return json({ results: await (await getServices()).searchAksCatalog(q.q, q.limit ?? 20) });
  },

  "GET /api/game": async (req, url) => {
    const q = z
      .object({
        appid: z.coerce.number().int().positive(),
        edition: z.string().trim().min(1).max(32).optional(),
        // Optional: lets region detection fall back to the viewer's Steam profile country.
        steamId: z.string().regex(steamIdSchema).optional(),
      })
      .parse(params(url));
    const { region } = await requestRegion(req, q.steamId);
    return after(json(await (await getServices()).getGameDetail(q.appid, region, q.edition)), { type: "drain" });
  },

  "POST /api/match": async (req) => {
    const { appid, aksId } = z
      .object({ appid: z.number().int().positive(), aksId: z.number().int().positive().nullable() })
      .parse(await body(req));
    await (await getServices()).setManualMatch(appid, aksId);
    return after(json({ ok: true }), { type: "drain" });
  },

  "GET /api/overview": async (req, url) => {
    const q = z
      .object({
        steamId: z.string().regex(steamIdSchema, "steamId must be a SteamID64"),
        refresh: z.enum(["0", "1", "true", "false"]).optional(),
      })
      .parse(params(url));
    const { region } = await requestRegion(req, q.steamId);
    const refresh = q.refresh === "1" || q.refresh === "true";
    const overview = await (await getServices()).getOverview(q.steamId, region, { refresh });
    return after(json(overview), { type: "overview", steamId: q.steamId, region });
  },

  "GET /api/region": async (req, url) => {
    const steamId = url.searchParams.get("steamId");
    const { region, source } = await requestRegion(req, steamId && steamIdSchema.test(steamId) ? steamId : undefined);
    return json({ region, source, default: DEFAULT_REGION, supported: supported() });
  },

  "POST /api/region": async (req) => {
    const { country } = z
      .object({
        // null clears the override (back to automatic detection)
        country: z
          .string()
          .nullable()
          .refine((c) => c === null || normaliseCountry(c) !== null, "country must be an ISO 3166-1 alpha-2 code"),
      })
      .parse(await body(req));
    if (country === null) return json({ ok: true, region: null }, { cookies: [setCookie(REGION_COOKIE, "", { maxAge: 0 })] });
    const region = resolveRegion(normaliseCountry(country));
    return json({ ok: true, region }, { cookies: [setCookie(REGION_COOKIE, region.country, { maxAge: ONE_YEAR })] });
  },

  "POST /api/resolve": async (req) => {
    const { input } = z.object({ input: z.string().trim().min(1).max(200) }).parse(await body(req));
    return json(await (await getServices()).resolveProfile(input));
  },

  /** Steam store search for the header search box: any game, wishlisted or not. */
  "GET /api/search": async (req, url) => {
    const { q } = z.object({ q: z.string().max(100) }).parse(params(url));
    const { region } = await requestRegion(req);
    return json({ region, results: await (await getServices()).searchGames(q, region) });
  },
};

export async function handleApi(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const route = routes[`${req.method} ${url.pathname.replace(/\/+$/, "")}`];
  if (!route) return json({ error: "not_found" }, { status: 404 });
  if (config.authRequired && url.pathname !== "/api/login" && !verifySession(config.cookieSecret, readCookie(req, SESSION_COOKIE))) {
    return json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return await route(req, url);
  } catch (err) {
    return errorResponse(err);
  }
}
