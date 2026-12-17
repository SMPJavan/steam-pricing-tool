// Shared helpers for API handlers (plain Web Request/Response: the same code runs in Next dev and in Lambda).
import { ZodError } from "zod";
import { REGION_COOKIE } from "./region";
import { regionForRequest } from "./request-region";

export const steamIdSchema = /^\d{17}$/;

export function json<T>(data: T, init?: ResponseInit & { cookies?: string[] }): Response {
  const headers = new Headers(init?.headers);
  headers.set("content-type", "application/json");
  headers.set("cache-control", "no-store");
  for (const c of init?.cookies ?? []) headers.append("set-cookie", c);
  return new Response(JSON.stringify(data), { status: init?.status ?? 200, headers });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof ZodError) {
    return json({ error: "invalid_request", issues: err.issues }, { status: 400 });
  }
  const name = err instanceof Error ? err.name : "";
  const message = err instanceof Error ? err.message : String(err);
  if (name === "ProfileNotFoundError") return json({ error: "not_found", message }, { status: 404 });
  if (name === "SourceError") return json({ error: "source_error", message }, { status: 502 });
  console.error("[api]", err);
  return json({ error: "internal_error", message }, { status: 500 });
}

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

export function setCookie(name: string, value: string, opts: { maxAge: number; httpOnly?: boolean; secure?: boolean }): string {
  return [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${opts.maxAge}`,
    "SameSite=Lax",
    ...(opts.httpOnly ? ["HttpOnly"] : []),
    ...(opts.secure ? ["Secure"] : []),
  ].join("; ");
}

export function requestRegion(req: Request, steamId?: string) {
  return regionForRequest({ cookie: readCookie(req, REGION_COOKIE), headers: req.headers }, steamId);
}
