import { promote } from "@/lib/prompts";

// POST {"version": 2} -> makes v2 the live version. No deploy needed.
export async function POST(req: Request, ctx: { params: Promise<{ name: string }> }) {
  const { name } = await ctx.params;
  const { version } = await req.json();
  const ok = await promote(name, Number(version));
  if (!ok) return Response.json({ error: "version not found" }, { status: 404 });
  return Response.json({ name, active_version: Number(version) });
}
