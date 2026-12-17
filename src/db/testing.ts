// Test helper: tables with a unique prefix per test file in DynamoDB Local (DYNAMODB_ENDPOINT, default :8000).
import { batchDelete, createDb, scanAll, TABLES, type Db } from "./dynamo";
import { dropTables, ensureTables } from "./setup";

const ENDPOINT = process.env.DYNAMODB_ENDPOINT || "http://localhost:8000";

export interface TestDb {
  db: Db;
  close(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const db = createDb({ prefix: `t${process.pid}${Math.random().toString(36).slice(2, 8)}-`, endpoint: ENDPOINT });
  await ensureTables(db);
  return { db, close: () => dropTables(db) };
}

/** Delete every item in every table. */
export async function resetDb(db: Db): Promise<void> {
  await Promise.all(
    TABLES.map(async (t) => batchDelete(db, t, (await scanAll(db, t)).map((i) => i.pk))),
  );
}
