import { getDb } from "@/db/dynamo";
import { ensureTables } from "@/db/setup";

await ensureTables(getDb());
console.log("tables ready");
