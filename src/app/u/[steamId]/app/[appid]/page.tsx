import { notFound } from "next/navigation";
import GameDetail from "@/components/GameDetail";

export default async function UserGamePage({ params }: { params: Promise<{ steamId: string; appid: string }> }) {
  const { steamId, appid } = await params;
  const id = Number(appid);
  if (!/^\d{17}$/.test(steamId) || !Number.isInteger(id) || id <= 0) notFound();
  return <GameDetail appid={id} steamId={steamId} />;
}
