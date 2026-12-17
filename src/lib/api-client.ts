// Browser fetch for /api: adds the body hash CloudFront's signed (OAC) requests to the API Lambda need, and sends
// the viewer to /login when the password gate rejects the request.
async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (typeof init.body === "string") headers.set("x-amz-content-sha256", await sha256Hex(init.body));
  const res = await fetch(path, { ...init, headers });
  // Already on /login (e.g. the header's region lookup): stay put, or every redirect nests another ?next=.
  if (res.status === 401 && !path.startsWith("/api/login") && window.location.pathname !== "/login") {
    const next = window.location.pathname + window.location.search;
    window.location.href = `/login?next=${encodeURIComponent(next)}`;
    // Never resolves: the page is navigating away.
    return new Promise<Response>(() => {});
  }
  return res;
}
