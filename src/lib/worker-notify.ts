// Hands background work to the worker Lambda (AWS only: locally `pnpm worker` polls and background tasks run
// in-process). Throttled per Lambda instance, since the overview page polls while reseller data loads.
import { config } from "@/config";
import type { Region } from "@/domain/types";

export type WorkerEvent =
  | { type: "refresh" }
  | { type: "drain" }
  | { type: "overview"; steamId: string; region: Region };

const THROTTLE_MS: Record<WorkerEvent["type"], number> = { refresh: 0, drain: 30_000, overview: 120_000 };
const lastSent = new Map<string, number>();

const throttleKey = (e: WorkerEvent) => (e.type === "overview" ? `overview:${e.steamId}:${e.region.country}` : e.type);

export async function notifyWorker(event: WorkerEvent, now = Date.now()): Promise<boolean> {
  const fn = config.workerFunctionName;
  if (!fn) return false;
  const key = throttleKey(event);
  if (now - (lastSent.get(key) ?? 0) < THROTTLE_MS[event.type]) return false;
  lastSent.set(key, now);
  const { LambdaClient, InvokeCommand } = await import("@aws-sdk/client-lambda");
  try {
    await new LambdaClient({}).send(
      new InvokeCommand({ FunctionName: fn, InvocationType: "Event", Payload: new TextEncoder().encode(JSON.stringify(event)) }),
    );
    return true;
  } catch (e) {
    lastSent.delete(key);
    console.error("[worker-notify] invoke failed:", e);
    return false;
  }
}
