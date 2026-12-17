"use client";

import GameDetail from "@/components/GameDetail";
import { useRouteParams } from "@/lib/route-params";

/** /app/<appid> and /u/<steamId>/app/<appid> (served for every game URL; see next.config.ts). */
export default function GamePage() {
  const params = useRouteParams();
  if (params === undefined) return null;
  if (!params?.appid) return <p className="muted">Page not found.</p>;
  return <GameDetail key={`${params.steamId}:${params.appid}`} appid={params.appid} steamId={params.steamId} />;
}
