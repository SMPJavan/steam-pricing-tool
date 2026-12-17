import type { SourceName } from "@/services/types";

const MESSAGES: Record<SourceName, string> = {
  steam: "Couldn't reach Steam — showing cached data.",
  itad: "Couldn't reach IsThereAnyDeal — showing cached prices.",
  aks: "Couldn't fetch AllKeyShop prices for some games — reseller data may be missing.",
};

/** Non-blocking stale-data notice, one line per failed source. */
export default function SourceErrorBanner({ sources }: { sources: SourceName[] }) {
  if (!sources.length) return null;
  return (
    <div role="status" className="stack">
      {sources.map((s) => (
        <p key={s} className="notice warn">
          {MESSAGES[s]}
        </p>
      ))}
    </div>
  );
}
