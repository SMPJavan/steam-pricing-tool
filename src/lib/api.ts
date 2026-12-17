// Shared helpers for API route handlers.
import { NextResponse, type NextRequest } from "next/server";
import { ZodError } from "zod";
import { REGION_COOKIE } from "./region";
import { regionForRequest } from "./request-region";

export const steamIdSchema = /^\d{17}$/;

export function json<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json(data, { ...init, headers: { "cache-control": "no-store", ...init?.headers } });
}

export function errorResponse(err: unknown): NextResponse {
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

export function requestRegion(req: NextRequest, steamId?: string) {
  return regionForRequest({ cookie: req.cookies.get(REGION_COOKIE)?.value, headers: req.headers }, steamId);
}
