import { notFound } from "next/navigation";
import Overview from "@/components/Overview";

export default async function WishlistPage({
  params,
  searchParams,
}: {
  params: Promise<{ steamId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { steamId } = await params;
  if (!/^\d{17}$/.test(steamId)) notFound();
  // Filters come from the route's own query: on a client-side link navigation, window.location
  // still holds the previous page's URL while the new page renders.
  const query = new URLSearchParams();
  for (const [k, v] of Object.entries(await searchParams)) if (typeof v === "string") query.set(k, v);
  return <Overview steamId={steamId} initialQuery={query.toString()} />;
}
