import { connection } from "next/server";
import { q, q1 } from "@/lib/db";
import { MODELS, providerEnabled } from "@/lib/providers";

export async function GET() {
  await connection();
  return Response.json({ runs: await q(`SELECT * FROM eval_runs ORDER BY id DESC LIMIT 20`) });
}

// POST {"prompt": "refund-qa", "dataset": "refund-qa", "versions": [1,2], "models": ["...", "..."]}
// Queues a background run; the worker picks it up.
export async function POST(req: Request) {
  const body = await req.json();
  const defaults = MODELS.filter((m) => providerEnabled(m.provider) && m.provider !== "mock").map((m) => m.id);
  const models: string[] = body.models?.length ? body.models : [defaults[0], defaults.at(-1)].filter(Boolean);
  const run = await q1(
    `INSERT INTO eval_runs (prompt_name, dataset_name, versions, models) VALUES ($1,$2,$3,$4) RETURNING id, status`,
    [
      body.prompt || "refund-qa",
      body.dataset || body.prompt || "refund-qa",
      JSON.stringify(body.versions?.length ? body.versions : [1, 2]),
      JSON.stringify(models.length ? models : ["mock-1"]),
    ],
  );
  return Response.json(run);
}
