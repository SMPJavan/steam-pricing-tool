import { notFound } from "next/navigation";
import GameDetail from "@/components/GameDetail";

export default async function GamePage({ params }: { params: Promise<{ appid: string }> }) {
  const { appid } = await params;
  const id = Number(appid);
  if (!Number.isInteger(id) || id <= 0) notFound();
  return <GameDetail appid={id} />;
}
