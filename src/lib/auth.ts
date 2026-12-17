// Single-password gate: scrypt password hash + an HMAC-signed session cookie (`<expiry ms>.<signature>`).
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "spt_session";
export const SESSION_MAX_AGE_S = 365 * 24 * 3600;

export function hashPassword(password: string, salt = randomBytes(16)): string {
  return `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 32).toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return timingSafeEqual(actual, expected);
}

const sign = (secret: string, payload: string) => createHmac("sha256", secret).update(payload).digest("base64url");

export function createSession(secret: string, now = Date.now()): string {
  const expires = String(now + SESSION_MAX_AGE_S * 1000);
  return `${expires}.${sign(secret, expires)}`;
}

export function verifySession(secret: string, token: string | null | undefined, now = Date.now()): boolean {
  if (!secret || !token) return false;
  const [expires, sig] = token.split(".");
  if (!expires || !sig || !(Number(expires) > now)) return false;
  const a = Buffer.from(sig);
  const b = Buffer.from(sign(secret, expires));
  return a.length === b.length && timingSafeEqual(a, b);
}
