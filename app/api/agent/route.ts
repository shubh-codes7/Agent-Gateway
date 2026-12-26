import { runAgent } from "@/lib/agent";

// POST {"messages": [{role, content}], "customer_name": "Asha"}
export async function POST(req: Request) {
  const { messages, customer_name } = await req.json();
  const base = process.env.GATEWAY_URL || new URL(req.url).origin;
  try {
    return Response.json(await runAgent(base, messages ?? [], customer_name));
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 502 });
  }
}
