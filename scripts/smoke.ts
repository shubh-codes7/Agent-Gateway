// End-to-end checks against a running gateway (local or deployed).
//   BASE_URL=http://localhost:3000 ADMIN_PASSWORD=tomato npm run smoke
const BASE = process.env.BASE_URL || "http://localhost:3000";
const ADMIN = "Basic " + Buffer.from(`${process.env.ADMIN_USER || "admin"}:${process.env.ADMIN_PASSWORD || "tomato"}`).toString("base64");

let passed = 0, failed = 0;
function check(name: string, ok: boolean, info = "") {
  ok ? passed++ : failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${info ? "  — " + info : ""}`);
}

async function team(body: object) {
  const r = await fetch(`${BASE}/api/eval/team`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return (await r.json()).api_key as string;
}

function chat(key: string, body: object, headers: Record<string, string> = {}) {
  return fetch(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, ...headers },
    body: JSON.stringify({ model: "auto", ...body }),
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const prov = await (await fetch(`${BASE}/api/eval/providers`)).json();
  check("GET /api/eval/providers", Array.isArray(prov.providers) && prov.providers.length > 0, JSON.stringify(prov));
  const providers: string[] = prov.providers;

  const key = await team({ rpm: 100 });
  check("POST /api/eval/team returns api_key", !!key);

  // M1 non-stream
  let r = await chat(key, { messages: [{ role: "user", content: "Say hello in 3 words" }] });
  let j = await r.json();
  check("chat completion (non-stream)", r.ok && !!j.choices?.[0]?.message, `provider=${r.headers.get("x-tomato-provider")}`);
  check("usage returned", j.usage?.total_tokens > 0, JSON.stringify(j.usage));

  // M1 stream
  r = await chat(key, { stream: true, messages: [{ role: "user", content: "Count from 1 to 5" }] });
  const text = await r.text();
  check("streaming SSE", r.ok && text.includes("data:") && text.includes("[DONE]"), `${text.length} bytes`);

  // M1 tools
  r = await chat(key, {
    messages: [{ role: "user", content: "What is the weather in Pune? Use the tool." }],
    tools: [{ type: "function", function: { name: "get_weather", description: "Get weather", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } }],
    tool_choice: "auto",
  });
  j = await r.json();
  check("tool calls", r.ok && !!j.choices?.[0]?.message?.tool_calls?.length, j.choices?.[0]?.message?.tool_calls?.[0]?.function?.name);

  // M2 chaos: fail the provider that would be picked first; request must still succeed
  for (const p of providers) {
    r = await chat(key, { messages: [{ role: "user", content: `Chaos test ${p}: reply OK` }] }, { "X-Tomato-Chaos": `fail-provider=${p}`, "X-Tomato-Cache": "skip" });
    const used = r.headers.get("x-tomato-provider");
    if (providers.length > 1) check(`chaos fail-provider=${p} still succeeds`, r.ok && used !== p, `served by ${used}`);
    await r.text();
  }

  // M3 rate limit
  const limited = await team({ rpm: 2 });
  const codes: number[] = [];
  for (let i = 0; i < 3; i++) {
    const x = await chat(limited, { messages: [{ role: "user", content: `rpm test ${i}` }] }, { "X-Tomato-Cache": "skip" });
    codes.push(x.status);
    await x.text();
  }
  check("rpm limit returns 429", codes[2] === 429, codes.join(","));

  // M3 budget
  const poor = await team({ budget_inr: 0.0000001 });
  await (await chat(poor, { messages: [{ role: "user", content: "budget test one" }] })).text();
  r = await chat(poor, { messages: [{ role: "user", content: "budget test two" }] });
  j = await r.json();
  check("budget exhausted returns 429", r.status === 429 && j.error?.code === "budget_exceeded", `${r.status} ${j.error?.code}`);

  // M5 blocked topic
  const strict = await team({ blocked_topics: ["crypto"] });
  r = await chat(strict, { messages: [{ role: "user", content: "Should I buy crypto today?" }] });
  j = await r.json();
  check("blocked topic rejected", r.status === 400 && j.error?.code === "blocked_topic", `${r.status}`);

  // M5 schema validation
  r = await chat(key, {
    messages: [{ role: "user", content: "Give me a refund decision for a 500 rupee order delivered yesterday." }],
    response_format: { type: "json_schema", json_schema: { name: "decision", schema: { type: "object", properties: { approve: { type: "boolean" }, reason: { type: "string" } }, required: ["approve", "reason"] } } },
  });
  j = await r.json();
  check("json schema output", r.ok && ["valid", "repaired"].includes(r.headers.get("x-tomato-schema") || ""), `schema=${r.headers.get("x-tomato-schema")}`);

  // M4 semantic cache: same question twice -> 2nd is a hit; other team -> miss; different number -> miss
  const c1 = await team({});
  const q = { messages: [{ role: "user", content: "What is the capital of France?" }], temperature: 0 };
  await (await chat(c1, q)).text();
  await sleep(300);
  r = await chat(c1, { ...q, messages: [{ role: "user", content: "what is the capital of france" }] });
  check("semantic cache hit on repeat", r.headers.get("x-tomato-cache") === "hit", `${r.headers.get("x-tomato-cache")}`);
  await r.text();
  const c2 = await team({});
  r = await chat(c2, q);
  check("cache isolated per team", r.headers.get("x-tomato-cache") !== "hit", `${r.headers.get("x-tomato-cache")}`);
  await r.text();
  await (await chat(c1, { messages: [{ role: "user", content: "Status of order 1001?" }] })).text();
  await sleep(300);
  r = await chat(c1, { messages: [{ role: "user", content: "Status of order 1002?" }] });
  check("cache never mixes different numbers", r.headers.get("x-tomato-cache") !== "hit", `${r.headers.get("x-tomato-cache")}`);
  await r.text();

  // M5 PII redaction (check trace after worker drains)
  await (await chat(key, { messages: [{ role: "user", content: "My phone is 9876543210 and email asha@example.com, PAN ABCDE1234F" }] }, { "X-Tomato-Cache": "skip" })).text();
  await sleep(2500);
  const m = await (await fetch(`${BASE}/api/metrics`, { headers: { Authorization: ADMIN } })).json();
  const leak = JSON.stringify(m.recent).match(/9876543210|asha@example\.com|ABCDE1234F/);
  check("traces written by async worker", m.recent?.length > 0, `${m.recent?.length} recent traces`);
  check("PII redacted in traces", !leak && JSON.stringify(m.recent).includes("REDACTED_PHONE"));

  // M6 prompt registry + promote
  r = await chat(key, { tomato_prompt: { name: "refund-qa", variables: { window_days: 7 } }, messages: [{ role: "user", content: "What is the refund window?" }] }, { "X-Tomato-Cache": "skip" });
  check("prompt from registry", r.ok, (await r.json()).choices?.[0]?.message?.content?.slice(0, 60));
  r = await fetch(`${BASE}/api/prompts/refund-qa/promote`, { method: "POST", headers: { Authorization: ADMIN, "Content-Type": "application/json" }, body: JSON.stringify({ version: 2 }) });
  check("promote prompt v2", r.ok);
  await fetch(`${BASE}/api/prompts/refund-qa/promote`, { method: "POST", headers: { Authorization: ADMIN, "Content-Type": "application/json" }, body: JSON.stringify({ version: 1 }) });

  // M6 eval run
  r = await fetch(`${BASE}/api/evals`, { method: "POST", headers: { Authorization: ADMIN, "Content-Type": "application/json" }, body: JSON.stringify({ prompt: "refund-qa", dataset: "refund-qa", versions: [1, 2] }) });
  const run = await r.json();
  let status = "queued";
  for (let i = 0; i < 60 && !["done", "failed"].includes(status); i++) {
    await sleep(2000);
    const runs = (await (await fetch(`${BASE}/api/evals`, { headers: { Authorization: ADMIN } })).json()).runs;
    status = runs.find((x: any) => x.id === run.id)?.status;
  }
  check("eval run v1 vs v2 completes", status === "done", status);

  // M8 agent
  r = await fetch(`${BASE}/api/agent`, { method: "POST", headers: { Authorization: ADMIN, "Content-Type": "application/json" }, body: JSON.stringify({ customer_name: "Asha", messages: [{ role: "user", content: "Refund order ORD-1006 please, it arrived broken." }] }) });
  j = await r.json();
  check("refund agent end to end", r.ok && j.steps?.length > 0, `${j.steps?.map((s: any) => s.tool).join(" -> ")} | ${String(j.reply).slice(0, 80)}`);

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export {};
