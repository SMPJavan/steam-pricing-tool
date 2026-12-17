"use client";

import Overview from "@/components/Overview";
import { useRouteParams } from "@/lib/route-params";

/** /u/<steamId> (served for every wishlist URL; see next.config.ts). */
export default function WishlistPage() {
  const params = useRouteParams();
  if (params === undefined) return null;
  if (!params?.steamId || params.appid) return <NotFound />;
  // Filters come from the URL's own query, read with the params so both belong to the same navigation.
  return <Overview key={params.steamId} steamId={params.steamId} initialQuery={params.query} />;
}

function NotFound() {
  return <p className="muted">Page not found.</p>;
}
