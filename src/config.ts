import "dotenv/config";

function optional(name: string, fallback = ""): string {
  return process.env[name] ?? fallback;
}

export const config = {
  databaseUrl: optional("DATABASE_URL", "postgres://spt:spt@localhost:5432/spt"),
  steamApiKey: optional("STEAM_API_KEY"),
  itadApiKey: optional("ITAD_API_KEY"),
  aksThrottleMs: Number(optional("AKS_THROTTLE_MS", "5000")),
};
