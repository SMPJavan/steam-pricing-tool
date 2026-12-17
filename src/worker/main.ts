import { closePool, getPool } from "@/db/client";
import { createAksApi } from "@/services/deps";
import { runWorkerLoop } from "./loop";

const controller = new AbortController();
for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    console.log(`${sig}: finishing current job...`);
    controller.abort();
  });
}

const deps = { db: getPool(), aks: await createAksApi() };
console.log("worker started");
await runWorkerLoop(deps, { signal: controller.signal });
await closePool();
console.log("worker stopped");
