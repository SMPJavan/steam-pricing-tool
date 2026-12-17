// DynamoDB access: one table per entity, every table keyed by a string `pk` (see TABLES). Histories are stored
// as coarse, gzipped items (one per game/source/region) so a refresh writes one item per game, not per price point.
import { gunzipSync, gzipSync } from "node:zlib";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { config } from "@/config";
import { chunk } from "@/lib/chunk";

export const TABLES = [
  "wishlists",
  "apps",
  "app_itad",
  "game_matches",
  "itad_steam",
  "itad_history",
  "itad_info",
  "steam_prices",
  "aks",
  "catalog",
  "meta",
  "jobs",
] as const;
export type Table = (typeof TABLES)[number];

export type Item = Record<string, unknown> & { pk: string };

export interface Db {
  doc: DynamoDBDocumentClient;
  /** Physical table name (prefixed per environment / test run). */
  name(t: Table): string;
}

export function createDb(opts: { prefix: string; endpoint?: string; region?: string }): Db {
  const client = new DynamoDBClient({
    region: opts.region ?? process.env.AWS_REGION ?? "eu-west-2",
    ...(opts.endpoint
      ? { endpoint: opts.endpoint, credentials: { accessKeyId: "local", secretAccessKey: "local" } }
      : {}),
  });
  const doc = DynamoDBDocumentClient.from(client, {
    marshallOptions: { removeUndefinedValues: true, convertClassInstanceToMap: false },
  });
  return { doc, name: (t) => `${opts.prefix}${t}` };
}

let shared: Db | null = null;

export function getDb(): Db {
  return (shared ??= createDb({ prefix: config.tablePrefix, endpoint: config.dynamoEndpoint || undefined }));
}

export async function getItem<T extends Item>(db: Db, t: Table, pk: string): Promise<T | null> {
  const { Item } = await db.doc.send(new GetCommand({ TableName: db.name(t), Key: { pk } }));
  return (Item as T | undefined) ?? null;
}

/** Items by key (missing keys are absent from the map). Retries unprocessed keys. */
export async function batchGet<T extends Item>(db: Db, t: Table, pks: string[]): Promise<Map<string, T>> {
  const out = new Map<string, T>();
  const table = db.name(t);
  for (const part of chunk([...new Set(pks)], 100)) {
    let keys: Record<string, unknown>[] | undefined = part.map((pk) => ({ pk }));
    for (let attempt = 0; keys?.length; attempt++) {
      const res: { Responses?: Record<string, unknown[]>; UnprocessedKeys?: Record<string, { Keys?: Record<string, unknown>[] }> } =
        await db.doc.send(new BatchGetCommand({ RequestItems: { [table]: { Keys: keys } } }));
      for (const it of res.Responses?.[table] ?? []) out.set((it as T).pk, it as T);
      keys = res.UnprocessedKeys?.[table]?.Keys;
      if (keys?.length) await backoff(attempt);
    }
  }
  return out;
}

export async function putItem(db: Db, t: Table, item: Item): Promise<void> {
  await db.doc.send(new PutCommand({ TableName: db.name(t), Item: item }));
}

export async function batchPut(db: Db, t: Table, items: Item[]): Promise<void> {
  await batchWrite(db, t, items.map((Item) => ({ PutRequest: { Item } })));
}

export async function batchDelete(db: Db, t: Table, pks: string[]): Promise<void> {
  await batchWrite(db, t, pks.map((pk) => ({ DeleteRequest: { Key: { pk } } })));
}

async function batchWrite(db: Db, t: Table, requests: Record<string, unknown>[]): Promise<void> {
  const table = db.name(t);
  for (const part of chunk(requests, 25)) {
    let reqs: Record<string, unknown>[] | undefined = part;
    for (let attempt = 0; reqs?.length; attempt++) {
      const res = await db.doc.send(new BatchWriteCommand({ RequestItems: { [table]: reqs as never } }));
      reqs = res.UnprocessedItems?.[table] as Record<string, unknown>[] | undefined;
      if (reqs?.length) await backoff(attempt);
    }
  }
}

export async function deleteItem(db: Db, t: Table, pk: string, condition?: { expr: string; values: Record<string, unknown> }) {
  try {
    await db.doc.send(
      new DeleteCommand({
        TableName: db.name(t),
        Key: { pk },
        ...(condition ? { ConditionExpression: condition.expr, ExpressionAttributeValues: condition.values } : {}),
      }),
    );
  } catch (e) {
    if (!isConditionFailed(e)) throw e;
  }
}

/** SET the given attributes (others untouched); creates the item when missing. Undefined values are skipped. */
export async function updateItem(db: Db, t: Table, pk: string, fields: Record<string, unknown>): Promise<void> {
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
  if (!entries.length) return;
  await db.doc.send(
    new UpdateCommand({
      TableName: db.name(t),
      Key: { pk },
      UpdateExpression: `SET ${entries.map((_, i) => `#k${i} = :v${i}`).join(", ")}`,
      ExpressionAttributeNames: Object.fromEntries(entries.map(([k], i) => [`#k${i}`, k])),
      ExpressionAttributeValues: Object.fromEntries(entries.map(([, v], i) => [`:v${i}`, v])),
    }),
  );
}

/** Whole table (small tables only: jobs, meta, wishlists). */
export async function scanAll<T extends Item>(db: Db, t: Table): Promise<T[]> {
  const out: T[] = [];
  let start: Record<string, unknown> | undefined;
  do {
    const res = await db.doc.send(new ScanCommand({ TableName: db.name(t), ExclusiveStartKey: start }));
    out.push(...((res.Items ?? []) as T[]));
    start = res.LastEvaluatedKey;
  } while (start);
  return out;
}

export const isConditionFailed = (e: unknown) => (e as { name?: string })?.name === "ConditionalCheckFailedException";

const backoff = (attempt: number) => new Promise((r) => setTimeout(r, Math.min(1000, 50 * 2 ** attempt)));

/** JSON -> gzipped bytes (a binary attribute), and back. */
export const gz = (value: unknown): Uint8Array => gzipSync(JSON.stringify(value));
export const ungz = <T>(bytes: Uint8Array | undefined | null, fallback: T): T =>
  bytes ? (JSON.parse(gunzipSync(bytes).toString("utf8")) as T) : fallback;

/** Date <-> stored ISO string. */
export const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
export const date = (s: unknown): Date | null => (typeof s === "string" && s ? new Date(s) : null);
