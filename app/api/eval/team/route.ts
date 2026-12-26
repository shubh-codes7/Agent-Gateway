// Test hook: create a team with one key. Enabled only when EVAL_HOOKS=1.
import { getDb } from "@/lib/db";
import { createTeam } from "@/lib/schema";

export async function POST(req: Request) {
  if (process.env.EVAL_HOOKS !== "1") return Response.json({ error: "eval hooks disabled" }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  const db = await getDb();
  const { api_key, team_id } = await createTeam(db, {
    name: body.name || `eval-${Date.now()}`,
    rpm: body.rpm ?? null,
    budget_inr: body.budget_inr ?? null,
    blocked_topics: Array.isArray(body.blocked_topics) ? body.blocked_topics : [],
    policy: body.policy,
  });
  return Response.json({ api_key, team_id });
}
