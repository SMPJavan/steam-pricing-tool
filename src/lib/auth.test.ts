import { describe, expect, it } from "vitest";
import { createSession, hashPassword, verifyPassword, verifySession } from "./auth";

describe("auth", () => {
  it("verifies scrypt password hashes", () => {
    const h = hashPassword("hunter2");
    expect(verifyPassword("hunter2", h)).toBe(true);
    expect(verifyPassword("hunter3", h)).toBe(false);
    expect(verifyPassword("hunter2", "garbage")).toBe(false);
  });

  it("accepts only unexpired sessions signed with the secret", () => {
    const t = createSession("s3cret", 1_000);
    expect(verifySession("s3cret", t, 2_000)).toBe(true);
    expect(verifySession("other", t, 2_000)).toBe(false);
    expect(verifySession("s3cret", t, 1_000 + 366 * 86_400_000)).toBe(false);
    expect(verifySession("s3cret", `${t}x`, 2_000)).toBe(false);
    expect(verifySession("s3cret", null)).toBe(false);
    expect(verifySession("", t, 2_000)).toBe(false);
  });
});
