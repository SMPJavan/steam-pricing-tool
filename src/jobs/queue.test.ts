import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getItem, ungz, updateItem } from "@/db/dynamo";
import { createTestDb, resetDb, type TestDb } from "@/db/testing";
import type { AksApi } from "@/domain/ports";
import type { AksHistory } from "@/domain/types";
import { aksHistoryKey, claim, complete, countActive, enqueue, fail, jobStates } from "./queue";
import { ensureCatalogFresh, processNextJob } from "./runner";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());
beforeEach(() => resetDb(t.db));

const hist = (aksId: number) => ({ kind: "aks_history" as const, key: aksHistoryKey(aksId, "EUR"), payload: { aksId, currency: "EUR" as const } });

describe("queue", () => {
  it("dedupes active jobs per kind+key and keeps the most urgent priority", async () => {
    const a = await enqueue(t.db, { ...hist(1), priority: 5 });
    const b = await enqueue(t.db, { ...hist(1), priority: 2 });
    const c = await enqueue(t.db, { ...hist(1), priority: 9 });
    expect(a.created).toBe(true);
    expect(b).toEqual({ id: a.id, created: false });
    expect(c.created).toBe(false);
    const job = await claim(t.db);
    expect(job?.priority).toBe(2);
    expect(await countActive(t.db)).toBe(1);
  });

  it("allows re-enqueue once the previous job is done", async () => {
    const a = await enqueue(t.db, hist(1));
    await claim(t.db);
    await complete(t.db, a.id);
    const b = await enqueue(t.db, hist(1));
    expect(b).toEqual({ id: a.id, created: true }); // one item per kind+key: the finished job is replaced
  });

  it("claims by priority then insertion order, skipping locked rows", async () => {
    await enqueue(t.db, { ...hist(1), priority: 3 });
    await enqueue(t.db, { ...hist(2), priority: 1 });
    await enqueue(t.db, { ...hist(3), priority: 1 });
    const claimed = await Promise.all([claim(t.db), claim(t.db), claim(t.db), claim(t.db)]);
    const ids = claimed.filter(Boolean).map((j) => (j!.payload as { aksId: number }).aksId);
    expect(ids.sort()).toEqual([1, 2, 3]);
    expect(claimed.filter((j) => j === null)).toHaveLength(1);
  });

  it("claims in priority order sequentially", async () => {
    await enqueue(t.db, { ...hist(1), priority: 3 });
    await enqueue(t.db, { ...hist(2), priority: 1 });
    await enqueue(t.db, { ...hist(3), priority: 1 });
    const order = [];
    for (let j; (j = await claim(t.db)); ) order.push((j.payload as { aksId: number }).aksId);
    expect(order).toEqual([2, 3, 1]);
  });

  it("retries with backoff then fails after max attempts", async () => {
    const { id } = await enqueue(t.db, { ...hist(1), maxAttempts: 2 });
    await claim(t.db);
    expect(await fail(t.db, id, new Error("boom"))).toBe("pending");
    expect(await claim(t.db)).toBeNull(); // backoff: run_after in the future
    await updateItem(t.db, "jobs", id, { runAfter: new Date().toISOString() });
    const again = await claim(t.db);
    expect(again?.attempts).toBe(2);
    expect(await fail(t.db, id, "boom2")).toBe("failed");
    const states = await jobStates(t.db, "aks_history", [aksHistoryKey(1, "EUR")]);
    expect(states.get("1:EUR")?.status).toBe("failed");
    expect((await getItem(t.db, "jobs", id))?.lastError).toBe("boom2");
  });

  it("re-claims running jobs with stale locks", async () => {
    const { id } = await enqueue(t.db, hist(1));
    await claim(t.db);
    expect(await claim(t.db)).toBeNull();
    await updateItem(t.db, "jobs", id, { lockedAt: new Date(Date.now() - 3_600_000).toISOString() });
    expect((await claim(t.db))?.id).toBe(id);
  });
});

describe("runner + handlers", () => {
  const history: AksHistory = {
    aksId: 42,
    currency: "EUR",
    merchants: { "9": { id: 9, name: "Loaded" } },
    editions: { "1": { id: "1", name: "Standard" } },
    regions: { "1": { id: "1", name: "Steam Global" } },
    records: [
      { merchantId: 9, editionId: "1", regionId: "1", price: 10.5, start: "2026-03-07T00:00:00Z", end: "2026-03-10T00:00:00Z" },
      { merchantId: 9, editionId: "1", regionId: "1", price: 9.99, start: "2026-03-10T00:00:00Z", end: null },
    ],
  };
  const aks = (): AksApi => ({
    getCatalog: vi.fn(async () => [{ id: 42, name: "Elden Ring" }, { id: 43, name: "Hades" }]),
    getPriceHistory: vi.fn(async () => history),
  });

  it("aks_history stores records and meta idempotently", async () => {
    const deps = { db: t.db, aks: aks() };
    for (let i = 0; i < 2; i++) {
      await enqueue(t.db, hist(42));
      expect((await processNextJob(deps))?.ok).toBe(true);
    }
    const item = await getItem<{ pk: string; records: Uint8Array; merchants: Record<string, { name: string }> }>(
      t.db,
      "aks",
      "42#EUR",
    );
    const recs = ungz<[number, string, string, number, string, string | null][]>(item?.records, []);
    expect(recs.map((r) => r[3])).toEqual([10.5, 9.99]);
    expect(recs[1]![5]).toBeNull();
    expect(item?.merchants["9"]?.name).toBe("Loaded");
    expect(await processNextJob(deps)).toBeNull();
  });

  it("records failures for retry", async () => {
    const api = aks();
    vi.mocked(api.getPriceHistory).mockRejectedValueOnce(new Error("429"));
    await enqueue(t.db, hist(42));
    const res = await processNextJob({ db: t.db, aks: api });
    expect(res).toMatchObject({ ok: false, error: "429" });
    expect(await getItem(t.db, "jobs", res!.job.id)).toMatchObject({ status: "pending", attempts: 1 });
  });

  it("catalog refresh loads entries and is enqueued only when stale", async () => {
    expect(await ensureCatalogFresh(t.db)).toBe(true);
    expect((await processNextJob({ db: t.db, aks: aks() }))?.job.kind).toBe("aks_catalog_refresh");
    expect(await getItem(t.db, "meta", "catalog")).toMatchObject({ entryCount: 2, chunks: 1 });
    expect(await ensureCatalogFresh(t.db)).toBe(false);
    await updateItem(t.db, "meta", "catalog", { refreshedAt: new Date(Date.now() - 8 * 86_400_000).toISOString() });
    expect(await ensureCatalogFresh(t.db)).toBe(true);
  });
});
