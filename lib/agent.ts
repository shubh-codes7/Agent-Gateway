// Reference app: Tomato refund-resolution agent.
// It talks to LLMs ONLY through our gateway (OpenAI SDK pointed at /v1 with the agent team's key).
import OpenAI from "openai";
import { q, q1 } from "./db";

const REFUND_WINDOW_DAYS = 7;
const AUTO_REFUND_LIMIT_INR = 2000;

export const TOOLS: OpenAI.Chat.Completions.ChatCompletionTool[] = [
  {
    type: "function",
    function: {
      name: "get_order",
      description: "Look up an order by its id, e.g. ORD-1001",
      parameters: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "check_refund_policy",
      description: "Check whether an order can be refunded and whether a human must approve it",
      parameters: { type: "object", properties: { order_id: { type: "string" } }, required: ["order_id"] },
    },
  },
  {
    type: "function",
    function: {
      name: "issue_refund",
      description: "Issue a refund for an eligible order (only when amount <= 2000 INR)",
      parameters: {
        type: "object",
        properties: { order_id: { type: "string" }, reason: { type: "string" } },
        required: ["order_id", "reason"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "escalate_to_human",
      description: "Hand the case to a human agent (large refunds, angry customer, legal threats, unclear cases)",
      parameters: {
        type: "object",
        properties: { order_id: { type: "string" }, reason: { type: "string" } },
        required: ["reason"],
      },
    },
  },
];

async function policyFor(orderId: string) {
  const o = await q1<any>(`SELECT * FROM orders WHERE id = $1`, [orderId?.toUpperCase()]);
  if (!o) return { eligible: false, reason: "order not found" };
  if (o.refund_status !== "none") return { eligible: false, reason: `already ${o.refund_status}` };
  if (o.status === "cancelled") return { eligible: true, needs_human: false, reason: "cancelled orders are refunded" };
  if (o.status !== "delivered") return { eligible: false, reason: "order not delivered yet; it can be cancelled instead" };
  const days = (Date.now() - new Date(o.delivered_at).getTime()) / 86_400_000;
  if (days > REFUND_WINDOW_DAYS) return { eligible: false, reason: `delivered ${Math.floor(days)} days ago, window is ${REFUND_WINDOW_DAYS} days` };
  const needsHuman = Number(o.amount_inr) > AUTO_REFUND_LIMIT_INR;
  return { eligible: true, needs_human: needsHuman, reason: needsHuman ? "amount above 2000 INR needs human approval" : "within policy" };
}

export async function runTool(name: string, args: any) {
  switch (name) {
    case "get_order": {
      const o = await q1(`SELECT id, item, amount_inr, status, delivered_at, refund_status FROM orders WHERE id = $1`, [
        String(args.order_id ?? "").toUpperCase(),
      ]);
      return o ?? { error: "order not found" };
    }
    case "check_refund_policy":
      return policyFor(String(args.order_id ?? ""));
    case "issue_refund": {
      const p = await policyFor(String(args.order_id ?? ""));
      if (!p.eligible) return { refunded: false, reason: p.reason };
      if (p.needs_human) return { refunded: false, reason: "needs human approval; call escalate_to_human" };
      await q(`UPDATE orders SET refund_status = 'refunded' WHERE id = $1`, [String(args.order_id).toUpperCase()]);
      return { refunded: true };
    }
    case "escalate_to_human":
      if (args.order_id) {
        await q(`UPDATE orders SET refund_status = 'escalated' WHERE id = $1 AND refund_status = 'none'`, [
          String(args.order_id).toUpperCase(),
        ]);
      }
      return { escalated: true, ticket: "HUM-" + Math.floor(Math.random() * 9000 + 1000) };
    default:
      return { error: `unknown tool ${name}` };
  }
}

export async function runAgent(gatewayBaseUrl: string, messages: any[], customerName = "Customer") {
  const apiKey = (await q1<any>(`SELECT value FROM settings WHERE key = 'agent_api_key'`))!.value;
  const client = new OpenAI({ apiKey, baseURL: `${gatewayBaseUrl}/v1` });
  const convo = [...messages];
  const steps: any[] = [];

  for (let i = 0; i < 6; i++) {
    const res = await client.chat.completions.create(
      {
        model: "auto",
        messages: convo,
        tools: TOOLS,
        temperature: 0,
        // our gateway extension: system prompt comes from the prompt registry (active version)
        tomato_prompt: { name: "refund-agent", variables: { customer_name: customerName } },
      } as any,
      { headers: { "X-Tomato-Route": "refunds" } },
    );
    const msg = (res as any).choices[0].message;
    convo.push(msg);
    if (!msg.tool_calls?.length) return { reply: msg.content ?? "", steps, messages: convo };
    for (const call of msg.tool_calls) {
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || "{}");
      } catch {}
      const result = await runTool(call.function.name, args);
      steps.push({ tool: call.function.name, args, result });
      convo.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) });
    }
  }
  return { reply: "Sorry, I could not finish this request. A human agent will follow up.", steps, messages: convo };
}
