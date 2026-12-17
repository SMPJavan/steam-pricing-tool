// Loads secrets from SSM (SecureString) into process.env once per cold start; config reads them lazily.
import { GetParametersCommand, SSMClient } from "@aws-sdk/client-ssm";

const PARAMS: Record<string, string> = {
  "steam-api-key": "STEAM_API_KEY",
  "itad-api-key": "ITAD_API_KEY",
  "password-hash": "PASSWORD_HASH",
  "cookie-secret": "COOKIE_SECRET",
};

let loaded: Promise<void> | null = null;

export function loadSecrets(prefix = process.env.SSM_PREFIX ?? "/spt/"): Promise<void> {
  return (loaded ??= (async () => {
    const res = await new SSMClient({}).send(
      new GetParametersCommand({ Names: Object.keys(PARAMS).map((p) => prefix + p), WithDecryption: true }),
    );
    for (const p of res.Parameters ?? []) {
      const env = PARAMS[p.Name!.slice(prefix.length)];
      // CHANGE_ME = placeholder Terraform created before the real value was set.
      if (env && p.Value && p.Value !== "CHANGE_ME") process.env[env] = p.Value;
    }
    if (res.InvalidParameters?.length) console.warn("[secrets] missing:", res.InvalidParameters.join(", "));
  })().catch((e) => {
    loaded = null;
    throw e;
  }));
}
