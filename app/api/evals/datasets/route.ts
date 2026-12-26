import { connection } from "next/server";
import { q } from "@/lib/db";

export async function GET() {
  await connection();
  return Response.json({ datasets: await q(`SELECT * FROM eval_datasets ORDER BY name`) });
}

// POST {"name": "...", "items": [{"variables": {}, "input": "...", "expected": "..."}]}
export async function POST(req: Request) {
  const { name, items } = await req.json();
  if (!name || !Array.isArray(items)) return Response.json({ error: "name and items[] required" }, { status: 400 });
  await q(
    `INSERT INTO eval_datasets (name, items) VALUES ($1, $2) ON CONFLICT (name) DO UPDATE SET items = EXCLUDED.items`,
    [name, JSON.stringify(items)],
  );
  return Response.json({ name, items: items.length });
}
