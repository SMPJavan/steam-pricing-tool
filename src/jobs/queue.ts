// DynamoDB-backed job queue: one item per kind+key (the latest job), so at most one active job per kind+key.
import { batchGet, getItem, isConditionFailed, scanAll, type Db, type Item } from "@/db/dynamo";
import type { Currency } from "@/domain/types";
import { PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

export interface JobPayloads {
  aks_history: { aksId: number; currency: Currency };
  aks_catalog_refresh: Record<string, never>;
}
export type JobKind = keyof JobPayloads;
export type JobStatus = "pending" | "running" | "done" | "failed";

export interface Job<K extends JobKind = JobKind> {
  /** kind#key */
  id: string;
  kind: K;
  key: string;
  payload: JobPayloads[K];
  priority: number;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
}

interface JobRecord extends Item {
  kind: JobKind;
  key: string;
  payload: JobPayloads[JobKind];
  priority: number;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  runAfter: string;
  lockedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export const aksHistoryKey = (aksId: number, currency: Currency) => `${aksId}:${currency}`;
export const CATALOG_KEY = "catalog";
export const jobId = (kind: JobKind, key: string) => `${kind}#${key}`;

/** Running jobs not completed within this window are considered abandoned and re-claimable. */
const STALE_LOCK_MS = 15 * 60_000;

const isActive = (s: JobStatus) => s === "pending" || s === "running";

function toJob(r: JobRecord): Job {
  return {
    id: r.pk,
    kind: r.kind,
    key: r.key,
    payload: r.payload,
    priority: r.priority,
    status: r.status,
    attempts: r.attempts,
    maxAttempts: r.maxAttempts,
    lastError: r.lastError ?? null,
  };
}

/**
 * Enqueue, deduped on kind+key: if an active job exists, its priority is raised to the
 * lower (more urgent) of the two. Returns the job id and whether a new job was created.
 */
export async function enqueue<K extends JobKind>(
  db: Db,
  job: { kind: K; key: string; payload: JobPayloads[K]; priority?: number; maxAttempts?: number },
): Promise<{ id: string; created: boolean }> {
  const id = jobId(job.kind, job.key);
  const priority = job.priority ?? 0;
  for (let attempt = 0; attempt < 3; attempt++) {
    const prev = await getItem<JobRecord>(db, "jobs", id);
    const now = new Date().toISOString();
    try {
      if (prev && isActive(prev.status)) {
        await db.doc.send(
          new UpdateCommand({
            TableName: db.name("jobs"),
            Key: { pk: id },
            UpdateExpression: "SET priority = :p, updatedAt = :now",
            ConditionExpression: "#s IN (:pending, :running)",
            ExpressionAttributeNames: { "#s": "status" },
            ExpressionAttributeValues: {
              ":p": Math.min(prev.priority, priority),
              ":now": now,
              ":pending": "pending",
              ":running": "running",
            },
          }),
        );
        return { id, created: false };
      }
      const item: JobRecord = {
        pk: id,
        kind: job.kind,
        key: job.key,
        payload: job.payload,
        priority,
        status: "pending",
        attempts: 0,
        maxAttempts: job.maxAttempts ?? 5,
        runAfter: now,
        lockedAt: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      await db.doc.send(
        new PutCommand({
          TableName: db.name("jobs"),
          Item: item,
          // Only replace a finished job (or create): a concurrent enqueue may have just created one.
          ConditionExpression: "attribute_not_exists(pk) OR updatedAt = :prev",
          ExpressionAttributeValues: { ":prev": prev?.updatedAt ?? "" },
        }),
      );
      return { id, created: true };
    } catch (e) {
      if (!isConditionFailed(e)) throw e;
    }
  }
  throw new Error(`enqueue ${id}: too much contention`);
}

/** Claim the most urgent runnable job (a conditional update, safe with concurrent workers). */
export async function claim(db: Db, kinds?: JobKind[]): Promise<Job | null> {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_LOCK_MS).toISOString();
  const runnable = (await scanAll<JobRecord>(db, "jobs"))
    .filter(
      (r) =>
        (!kinds || kinds.includes(r.kind)) &&
        ((r.status === "pending" && r.runAfter <= now.toISOString()) ||
          (r.status === "running" && !!r.lockedAt && r.lockedAt < staleBefore)),
    )
    .sort((a, b) => a.priority - b.priority || a.createdAt.localeCompare(b.createdAt) || a.pk.localeCompare(b.pk));
  for (const r of runnable) {
    try {
      const res = await db.doc.send(
        new UpdateCommand({
          TableName: db.name("jobs"),
          Key: { pk: r.pk },
          UpdateExpression: "SET #s = :running, attempts = attempts + :one, lockedAt = :now, updatedAt = :now",
          ConditionExpression: "updatedAt = :seen",
          ExpressionAttributeNames: { "#s": "status" },
          ExpressionAttributeValues: { ":running": "running", ":one": 1, ":now": now.toISOString(), ":seen": r.updatedAt },
          ReturnValues: "ALL_NEW",
        }),
      );
      return toJob(res.Attributes as JobRecord);
    } catch (e) {
      if (!isConditionFailed(e)) throw e;
    }
  }
  return null;
}

async function finish(db: Db, id: string, fields: Record<string, unknown>): Promise<void> {
  const entries = Object.entries({ ...fields, updatedAt: new Date().toISOString() });
  await db.doc.send(
    new UpdateCommand({
      TableName: db.name("jobs"),
      Key: { pk: id },
      UpdateExpression: `SET ${entries.map((_, i) => `#k${i} = :v${i}`).join(", ")}`,
      ConditionExpression: "attribute_exists(pk)",
      ExpressionAttributeNames: Object.fromEntries(entries.map(([k], i) => [`#k${i}`, k])),
      ExpressionAttributeValues: Object.fromEntries(entries.map(([, v], i) => [`:v${i}`, v])),
    }),
  );
}

export async function complete(db: Db, id: string): Promise<void> {
  await finish(db, id, { status: "done", lockedAt: null, lastError: null });
}

/** Exponential backoff: 30s, 60s, 120s, ... capped at 1h. */
export function backoffSeconds(attempts: number): number {
  return Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
}

/** Retry with backoff, or mark failed once attempts are exhausted. */
export async function fail(db: Db, id: string, error: unknown): Promise<JobStatus> {
  const msg = error instanceof Error ? error.message : String(error);
  const job = await getItem<JobRecord>(db, "jobs", id);
  if (!job) return "failed";
  const status: JobStatus = job.attempts >= job.maxAttempts ? "failed" : "pending";
  await finish(db, id, {
    status,
    runAfter: new Date(Date.now() + backoffSeconds(job.attempts) * 1000).toISOString(),
    lockedAt: null,
    lastError: msg.slice(0, 2000),
  });
  return status;
}

/** Latest job state per key for a kind. */
export async function jobStates(
  db: Db,
  kind: JobKind,
  keys: string[],
): Promise<Map<string, { status: JobStatus; updatedAt: Date; priority: number }>> {
  if (!keys.length) return new Map();
  const rows = await batchGet<JobRecord>(db, "jobs", keys.map((k) => jobId(kind, k)));
  return new Map(
    [...rows.values()].map((r) => [r.key, { status: r.status, updatedAt: new Date(r.updatedAt), priority: r.priority }]),
  );
}

export async function countActive(db: Db, kind?: JobKind): Promise<number> {
  return (await scanAll<JobRecord>(db, "jobs")).filter((r) => isActive(r.status) && (!kind || r.kind === kind)).length;
}
