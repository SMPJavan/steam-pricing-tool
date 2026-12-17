// API Lambda: Function URL (payload v2) behind CloudFront -> the shared /api handler.
import { handleApi } from "@/api/handle";
import { skipBackgroundTasks } from "@/services/background";
import { loadSecrets } from "./secrets";

skipBackgroundTasks();

interface UrlEvent {
  rawPath: string;
  rawQueryString?: string;
  headers?: Record<string, string>;
  cookies?: string[];
  body?: string;
  isBase64Encoded?: boolean;
  requestContext: { http: { method: string } };
}

export async function handler(event: UrlEvent) {
  await loadSecrets();
  const headers = new Headers(event.headers ?? {});
  if (event.cookies?.length) headers.set("cookie", event.cookies.join("; "));
  const method = event.requestContext.http.method;
  const proto = headers.get("x-forwarded-proto") ?? "https";
  const url = `${proto}://${headers.get("host") ?? "localhost"}${event.rawPath}${event.rawQueryString ? `?${event.rawQueryString}` : ""}`;
  const body = event.body && method !== "GET" && method !== "HEAD"
    ? event.isBase64Encoded ? Buffer.from(event.body, "base64") : event.body
    : undefined;
  const res = await handleApi(new Request(url, { method, headers, body }));
  const outHeaders: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    if (k !== "set-cookie") outHeaders[k] = v;
  });
  return {
    statusCode: res.status,
    headers: outHeaders,
    cookies: res.headers.getSetCookie(),
    body: await res.text(),
  };
}
