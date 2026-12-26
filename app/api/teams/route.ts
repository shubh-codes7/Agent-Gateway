import { connection } from "next/server";
import { getDb, q } from "@/lib/db";
import { createTeam } from "@/lib/schema";

export async function GET() {
  await connection();
  return Response.json({ teams: await q(`SELECT * FROM teams ORDER BY id`) });
}

// POST {"name", "rpm", "budget_inr", "blocked_topics", "policy"} -> {"team_id", "api_key"}
export async function POST(req: Request) {
  const body = await req.json();
  if (!body.name) return Response.json({ error: "name required" }, { status: 400 });
  return Response.json(await createTeam(await getDb(), body));
}
