import { connection } from "next/server";
import { addVersion, listPrompts } from "@/lib/prompts";

export async function GET() {
  await connection();
  return Response.json({ prompts: await listPrompts() });
}

// POST {"name": "refund-qa", "template": "... {{var}} ..."} -> creates the next version
export async function POST(req: Request) {
  const { name, template } = await req.json();
  if (!name || !template) return Response.json({ error: "name and template required" }, { status: 400 });
  return Response.json({ name, version: await addVersion(name, template) });
}
