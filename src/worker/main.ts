import { getDb } from "@/db/dynamo";
import { createAksApi } from "@/services/deps";
import { runWorkerLoop } from "./loop";

const controller = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    console.log(`${sig}: finishing current job...`);
    controller.abort();
  });
}

const deps = { db: getDb(), aks: await createAksApi() };
console.log("worker started");
await runWorkerLoop(deps, { signal: controller.signal });
console.log("worker stopped");
