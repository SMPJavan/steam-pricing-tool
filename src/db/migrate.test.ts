import { afterAll, beforeAll, expect, it } from "vitest";
import { migrate } from "./migrate";
import { createTestDb, type TestDb } from "./testing";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

it("is idempotent and records applied migrations", async () => {
  expect(await migrate(t.db)).toEqual([]);
  const { rows } = await t.db.query("SELECT name FROM schema_migrations");
  expect(rows.map((r) => r.name)).toContain("001_init.sql");
});
