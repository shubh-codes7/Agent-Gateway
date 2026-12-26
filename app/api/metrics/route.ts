import { connection } from "next/server";
import { overall, recentTraces, teamStats } from "@/lib/metrics";
import { allBreakers } from "@/lib/breaker";

export async function GET(req: Request) {
  await connection();
  const hours = Number(new URL(req.url).searchParams.get("hours") || 24);
  return Response.json({
    overall: await overall(hours),
    teams: await teamStats(hours),
    breakers: allBreakers(),
    recent: await recentTraces(20),
  });
}
