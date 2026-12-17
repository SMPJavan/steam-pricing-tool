import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { scanAll } from "@/db/dynamo";
import { createTestDb, type TestDb } from "@/db/testing";
import type { AksApi } from "@/domain/ports";
import { aksHistoryKey, enqueue } from "@/jobs/queue";
import { runWorkerLoop } from "./loop";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

it("processes jobs (catalog first) and stops on abort", async () => {
  const calls: string[] = [];
  const aks: AksApi = {
    getCatalog: vi.fn(async () => (calls.push("catalog"), [{ id: 1, name: "X" }])),
    getPriceHistory: vi.fn(async (aksId, currency) => {
      calls.push(`history:${aksId}`);
      return { aksId, currency, merchants: {}, editions: {}, regions: {}, records: [] };
    }),
  };
  await enqueue(t.db, { kind: "aks_history", key: aksHistoryKey(1, "EUR"), payload: { aksId: 1, currency: "EUR" } });
  const controller = new AbortController();
  const loop = runWorkerLoop({ db: t.db, aks }, { signal: controller.signal, idleMs: 20, log: () => {} });
  await vi.waitFor(() => expect(calls).toEqual(["catalog", "history:1"]));
  controller.abort();
  await loop;
  const jobs = await scanAll(t.db, "jobs");
  expect(jobs.map((j) => j.status)).toEqual(["done", "done"]);
});
