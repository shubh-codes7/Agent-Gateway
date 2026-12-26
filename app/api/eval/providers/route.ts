// Test hook: provider names accepted by the X-Tomato-Chaos header.
import { connection } from "next/server";
import { enabledProviders } from "@/lib/providers";

export async function GET() {
  await connection();
  if (process.env.EVAL_HOOKS !== "1") return Response.json({ error: "eval hooks disabled" }, { status: 404 });
  return Response.json({ providers: enabledProviders() });
}
