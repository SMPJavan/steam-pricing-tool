// Creates the tables in DynamoDB Local (AWS tables are created by Terraform with the same key schema).
import { CreateTableCommand, DeleteTableCommand, ListTablesCommand } from "@aws-sdk/client-dynamodb";
import { TABLES, type Db } from "./dynamo";

export async function ensureTables(db: Db): Promise<void> {
  const existing = new Set<string>();
  let start: string | undefined;
  do {
    const res = await db.doc.send(new ListTablesCommand({ ExclusiveStartTableName: start }));
    for (const n of res.TableNames ?? []) existing.add(n);
    start = res.LastEvaluatedTableName;
  } while (start);
  await Promise.all(
    TABLES.filter((t) => !existing.has(db.name(t))).map((t) =>
      db.doc.send(
        new CreateTableCommand({
          TableName: db.name(t),
          AttributeDefinitions: [{ AttributeName: "pk", AttributeType: "S" }],
          KeySchema: [{ AttributeName: "pk", KeyType: "HASH" }],
          BillingMode: "PAY_PER_REQUEST",
        }),
      ),
    ),
  );
}

export async function dropTables(db: Db): Promise<void> {
  await Promise.all(TABLES.map((t) => db.doc.send(new DeleteTableCommand({ TableName: db.name(t) })).catch(() => {})));
}
