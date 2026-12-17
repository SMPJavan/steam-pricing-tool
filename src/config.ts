import "dotenv/config";

const env = (name: string, fallback = ""): string => process.env[name] ?? fallback;

// Getters: in Lambda, secrets are loaded from SSM into process.env at cold start, after this module is imported.
export const config = {
  get tablePrefix() {
    return env("TABLE_PREFIX", "spt-");
  },
  /** DynamoDB Local in dev/tests (e.g. http://localhost:8000); empty in AWS. */
  get dynamoEndpoint() {
    return env("DYNAMODB_ENDPOINT");
  },
  get steamApiKey() {
    return env("STEAM_API_KEY");
  },
  get itadApiKey() {
    return env("ITAD_API_KEY");
  },
  get aksThrottleMs() {
    return Number(env("AKS_THROTTLE_MS", "5000"));
  },
  /** Worker Lambda to notify after API requests that leave background work; unset locally (`pnpm worker` polls). */
  get workerFunctionName() {
    return env("WORKER_FUNCTION_NAME");
  },
  /** Password gate: on when AUTH_REQUIRED=1 (always in AWS). PASSWORD_HASH is `scrypt$<salt hex>$<hash hex>`. */
  get authRequired() {
    return env("AUTH_REQUIRED") === "1";
  },
  get passwordHash() {
    return env("PASSWORD_HASH");
  },
  get cookieSecret() {
    return env("COOKIE_SECRET");
  },
};
