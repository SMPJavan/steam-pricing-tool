// Test helper: isolated schema per test file in the spt_test database.
import pg from "pg";
import "./client"; // type parsers
import { migrate } from "./migrate";

const TEST_URL = process.env.TEST_DATABASE_URL ?? "postgres://spt:spt@localhost:5432/spt_test";

export interface TestDb {
  db: pg.Pool;
  close(): Promise<void>;
}

export async function createTestDb(): Promise<TestDb> {
  const schema = `t_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new pg.Client({ connectionString: TEST_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  await admin.end();
  const db = new pg.Pool({ connectionString: TEST_URL, options: `-c search_path=${schema}`, max: 5 });
  await migrate(db);
  return {
    db,
    async close() {
      await db.query(`DROP SCHEMA ${schema} CASCADE`);
      await db.end();
    },
  };
}

/** Truncate all app tables (keeps migrations). */
export async function resetDb(db: pg.Pool): Promise<void> {
  const { rows } = await db.query<{ tablename: string }>(
    "SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename <> 'schema_migrations'",
  );
  if (rows.length) await db.query(`TRUNCATE ${rows.map((r) => r.tablename).join(", ")} RESTART IDENTITY`);
}
