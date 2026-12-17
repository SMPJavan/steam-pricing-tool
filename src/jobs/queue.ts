// Postgres-backed job queue. At most one active (pending/running) job per kind+key.
import type { Queryable } from "@/db/client";
import type { Currency } from "@/domain/types";

export interface JobPayloads {
  aks_history: { aksId: number; currency: Currency };
  aks_catalog_refresh: Record<string, never>;
}
export type JobKind = keyof JobPayloads;
export type JobStatus = "pending" | "running" | "done" | "failed";

export interface Job<K extends JobKind = JobKind> {
  id: number;
  kind: K;
  key: string;
  payload: JobPayloads[K];
  priority: number;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
}

export const aksHistoryKey = (aksId: number, currency: Currency) => `${aksId}:${currency}`;
export const CATALOG_KEY = "catalog";

/** Running jobs not completed within this window are considered abandoned and re-claimable. */
const STALE_LOCK = "15 minutes";

function toJob(r: Record<string, unknown>): Job {
  return {
    id: r.id as number,
    kind: r.kind as JobKind,
    key: r.key as string,
    payload: r.payload as JobPayloads[JobKind],
    priority: r.priority as number,
    status: r.status as JobStatus,
    attempts: r.attempts as number,
    maxAttempts: r.max_attempts as number,
    lastError: (r.last_error as string | null) ?? null,
  };
}

/**
 * Enqueue, deduped on kind+key: if an active job exists, its priority is raised to the
 * lower (more urgent) of the two. Returns the job id and whether a new row was created.
 */
export async function enqueue<K extends JobKind>(
  db: Queryable,
  job: { kind: K; key: string; payload: JobPayloads[K]; priority?: number; maxAttempts?: number },
): Promise<{ id: number; created: boolean }> {
  const { rows } = await db.query<{ id: number; created: boolean }>(
    `INSERT INTO jobs (kind, key, payload, priority, max_attempts)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (kind, key) WHERE status IN ('pending', 'running')
     DO UPDATE SET priority = LEAST(jobs.priority, EXCLUDED.priority), updated_at = now()
     RETURNING id, (xmax = 0) AS created`,
    [job.kind, job.key, JSON.stringify(job.payload), job.priority ?? 0, job.maxAttempts ?? 5],
  );
  return rows[0]!;
}

/** Claim the most urgent runnable job (SKIP LOCKED, safe with concurrent workers). */
export async function claim(db: Queryable, kinds?: JobKind[]): Promise<Job | null> {
  const { rows } = await db.query(
    `UPDATE jobs SET status = 'running', attempts = attempts + 1, locked_at = now(), updated_at = now()
     WHERE id = (
       SELECT id FROM jobs
       WHERE ((status = 'pending' AND run_after <= now())
              OR (status = 'running' AND locked_at < now() - interval '${STALE_LOCK}'))
         AND ($1::text[] IS NULL OR kind = ANY($1))
       ORDER BY priority, id
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     RETURNING *`,
    [kinds ?? null],
  );
  return rows[0] ? toJob(rows[0]) : null;
}

export async function complete(db: Queryable, id: number): Promise<void> {
  await db.query(
    "UPDATE jobs SET status = 'done', locked_at = NULL, last_error = NULL, updated_at = now() WHERE id = $1",
    [id],
  );
}

/** Exponential backoff: 30s, 60s, 120s, ... capped at 1h. */
export function backoffSeconds(attempts: number): number {
  return Math.min(3600, 30 * 2 ** Math.max(0, attempts - 1));
}

/** Retry with backoff, or mark failed once attempts are exhausted. */
export async function fail(db: Queryable, id: number, error: unknown): Promise<JobStatus> {
  const msg = error instanceof Error ? error.message : String(error);
  const { rows } = await db.query<{ status: JobStatus }>(
    `UPDATE jobs SET
       status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'pending' END,
       run_after = now() + make_interval(secs => LEAST(3600, 30 * power(2, GREATEST(attempts - 1, 0)))),
       locked_at = NULL, last_error = $2, updated_at = now()
     WHERE id = $1
     RETURNING status`,
    [id, msg.slice(0, 2000)],
  );
  return rows[0]?.status ?? "failed";
}

/** Latest job state per key for a kind (active job preferred over finished ones). */
export async function jobStates(
  db: Queryable,
  kind: JobKind,
  keys: string[],
): Promise<Map<string, { status: JobStatus; updatedAt: Date }>> {
  if (!keys.length) return new Map();
  const { rows } = await db.query<{ key: string; status: JobStatus; updated_at: Date }>(
    `SELECT DISTINCT ON (key) key, status, updated_at FROM jobs
     WHERE kind = $1 AND key = ANY($2)
     ORDER BY key, (status IN ('pending', 'running')) DESC, updated_at DESC`,
    [kind, keys],
  );
  return new Map(rows.map((r) => [r.key, { status: r.status, updatedAt: r.updated_at }]));
}

export async function countActive(db: Queryable, kind?: JobKind): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM jobs WHERE status IN ('pending', 'running') AND ($1::text IS NULL OR kind = $1)",
    [kind ?? null],
  );
  return rows[0]!.n;
}
