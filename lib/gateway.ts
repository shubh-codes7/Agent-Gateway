// The hot path: POST /v1/chat/completions
//
//  auth -> rate limit -> budget -> prompt registry -> blocked topics -> PII redaction
//       -> semantic cache -> route (policy) -> call provider with retries/fallback/breaker
//       -> stream or JSON back to client
//  After the response: budget update + trace pushed to the queue (never awaited by the client).
import { randomUUID } from "node:crypto";
import { q, q1 } from "./db";
import { hashKey } from "./schema";
import { MODELS, ModelInfo, costInr, getProvider, mockEnabled, providerEnabled } from "./providers";
import { canCall, recordFailure, recordSuccess } from "./breaker";
import { checkRpm } from "./limits";
import { findBlockedTopic, messageText, redact, redactMessages, stripFences, validateJson } from "./guardrails";
import { cacheLookup, cacheStore, contextHash } from "./cache";
import { renderPrompt } from "./prompts";

const TIMEOUT_MS = Number(process.env.PROVIDER_TIMEOUT_MS || 20_000);
const RETRIES_PER_MODEL = 2; // 1 try + 1 retry on the same model, then fall back to the next model

type Team = {
  id: number;
  name: string;
  rpm: number | null;
  budget_inr: string | null;
  token_budget: string | null;
  spent_inr: string;
  tokens_used: string;
  blocked_topics: string[];
  policy: string;
  routes: Record<string, string>;
  cache_enabled: boolean;
  cache_threshold: number;
  cache_ttl_sec: number;
  key_hash: string;
};

type Attempt = { provider: string; model: string; result: string; ms?: number };

// ---------- helpers ----------
export function errorResponse(status: number, message: string, code: string, extra: Record<string, string> = {}) {
  return Response.json({ error: { message, type: code, code } }, { status, headers: extra });
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function enqueueTrace(trace: Record<string, unknown>) {
  // Fire and forget: the client never waits for tracing.
  q(`INSERT INTO trace_queue (payload) VALUES ($1)`, [JSON.stringify(trace)]).catch((e) =>
    console.error("trace enqueue failed", e.message),
  );
}

// average latency per model, used by the "fastest" policy
const g = globalThis as unknown as { __lat?: Map<string, number> };
const latency = (g.__lat ??= new Map());
function noteLatency(model: string, ms: number) {
  const prev = latency.get(model);
  latency.set(model, prev === undefined ? ms : prev * 0.8 + ms * 0.2);
}

/** Order the candidate models for this request. */
export function pickModels(requested: string | undefined, policy: string): ModelInfo[] {
  const usable = MODELS.filter((m) => providerEnabled(m.provider));
  // mock only joins automatic routing when no real provider is configured
  const real = usable.filter((m) => m.provider !== "mock");
  const pool = real.length ? real : usable;

  const sorted = [...pool].sort((a, b) => {
    if (policy === "quality") return b.quality - a.quality;
    if (policy === "fastest") return (latency.get(a.id) ?? 1000 - a.quality) - (latency.get(b.id) ?? 1000 - b.quality);
    return a.inPerM + a.outPerM - (b.inPerM + b.outPerM); // cheapest
  });

  const exact = usable.find((m) => m.id === requested || `${m.provider}/${m.id}` === requested);
  if (exact) return [exact, ...sorted.filter((m) => m !== exact)];
  return sorted; // unknown model or "auto" -> team policy
}

function parseChaos(header: string | null): Set<string> {
  // "fail-provider=groq" or "fail-provider=groq,gemini"
  const out = new Set<string>();
  if (!header) return out;
  for (const part of header.split(/[;\s]+/)) {
    const [k, v] = part.split("=");
    if (k?.trim() === "fail-provider" && v) v.split(",").forEach((p) => out.add(p.trim()));
  }
  return out;
}

// ---------- provider call ----------
async function callUpstream(model: ModelInfo, body: any): Promise<Response> {
  if (model.provider === "mock") return mockProvider(body);
  const p = getProvider(model.provider);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const payload = { ...body, model: model.id };
    if (payload.stream) payload.stream_options = { include_usage: true };
    const send = () =>
      fetch(`${p.baseUrl}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.apiKey}` },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
    const res = await send();
    // Some providers reject stream_options; retry once without it (usage is then estimated).
    if (res.status === 400 && payload.stream_options) {
      const text = await res.clone().text();
      if (text.includes("stream_options")) {
        delete payload.stream_options;
        return await send();
      }
    }
    return res;
  } finally {
    clearTimeout(timer); // timeout only covers "until response headers arrive"
  }
}

type CallResult =
  | { ok: true; res: Response; model: ModelInfo; attempts: Attempt[]; fallback: boolean }
  | { ok: false; res?: Response; attempts: Attempt[] };

/** Try each model in order. Retry 429/5xx/timeouts with backoff, then fall back. */
async function callWithFallback(models: ModelInfo[], body: any, chaos: Set<string>): Promise<CallResult> {
  const attempts: Attempt[] = [];
  for (const model of models) {
    if (chaos.has(model.provider)) {
      attempts.push({ provider: model.provider, model: model.id, result: "chaos_fail" });
      continue;
    }
    for (let i = 0; i < RETRIES_PER_MODEL; i++) {
      if (!canCall(model.provider)) {
        attempts.push({ provider: model.provider, model: model.id, result: "circuit_open" });
        break;
      }
      const start = Date.now();
      try {
        const res = await callUpstream(model, body);
        const ms = Date.now() - start;
        if (res.ok) {
          recordSuccess(model.provider);
          noteLatency(model.id, ms);
          attempts.push({ provider: model.provider, model: model.id, result: "ok", ms });
          return { ok: true, res, model, attempts, fallback: attempts.length > 1 };
        }
        attempts.push({ provider: model.provider, model: model.id, result: `http_${res.status}`, ms });
        if (res.status !== 429 && res.status < 500) {
          // 4xx = our request is bad; another provider won't help. Give the error to the client.
          recordSuccess(model.provider); // provider is healthy
          return { ok: false, res, attempts };
        }
        recordFailure(model.provider);
      } catch (e: any) {
        recordFailure(model.provider);
        attempts.push({
          provider: model.provider,
          model: model.id,
          result: e.name === "AbortError" ? "timeout" : "network_error",
          ms: Date.now() - start,
        });
      }
      if (i < RETRIES_PER_MODEL - 1) await sleep(200 * 2 ** i + Math.random() * 100); // backoff with jitter
    }
  }
  return { ok: false, attempts };
}

// ---------- main handler ----------
export async function handleChatCompletion(body: any, headers: Headers): Promise<Response> {
  const t0 = Date.now();
  const requestId = "req_" + randomUUID().replace(/-/g, "").slice(0, 16);

  // 1. auth
  const auth = headers.get("authorization") || "";
  const key = auth.replace(/^Bearer\s+/i, "").trim();
  if (!key) return errorResponse(401, "Missing API key. Send Authorization: Bearer <key>", "invalid_api_key");
  const team = await q1<Team>(
    `SELECT t.*, k.key_hash FROM api_keys k JOIN teams t ON t.id = k.team_id WHERE k.key_hash = $1`,
    [hashKey(key)],
  );
  if (!team) return errorResponse(401, "Invalid API key", "invalid_api_key");

  if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
    return errorResponse(400, "messages must be a non-empty array", "invalid_request_error");
  }

  const route = headers.get("x-tomato-route") || "default";
  let policy = headers.get("x-tomato-policy") || team.routes?.[route] || team.policy || "cheapest";
  const autoPolicy = /^auto:(cheapest|fastest|quality)$/.exec(body.model || "");
  if (autoPolicy) policy = autoPolicy[1];

  const trace: Record<string, any> = {
    request_id: requestId,
    team_id: team.id,
    route,
    policy,
    model_requested: body.model ?? null,
    stream: !!body.stream,
    created_at: new Date(t0).toISOString(),
  };
  const finishTrace = (extra: Record<string, unknown>) =>
    enqueueTrace({ ...trace, latency_ms: Date.now() - t0, ...extra });

  // 2. rate limit (per key)
  const wait = checkRpm(team.key_hash, team.rpm);
  if (wait !== null) {
    finishTrace({ status: 429, error: "rate_limit_exceeded" });
    return errorResponse(429, `Rate limit of ${team.rpm} requests/minute exceeded for this key`, "rate_limit_exceeded", {
      "Retry-After": String(wait),
    });
  }

  // 3. budgets (per team)
  if (team.budget_inr !== null && Number(team.spent_inr) >= Number(team.budget_inr)) {
    finishTrace({ status: 429, error: "budget_exceeded" });
    return errorResponse(
      429,
      `Team budget of ₹${team.budget_inr} used up (spent ₹${Number(team.spent_inr).toFixed(4)})`,
      "budget_exceeded",
    );
  }
  if (team.token_budget !== null && Number(team.tokens_used) >= Number(team.token_budget)) {
    finishTrace({ status: 429, error: "token_budget_exceeded" });
    return errorResponse(429, `Team token budget of ${team.token_budget} used up`, "token_budget_exceeded");
  }

  // 4. prompt registry: {"tomato_prompt": {"name": "...", "version": 2?, "variables": {...}}}
  let messages = body.messages;
  if (body.tomato_prompt?.name) {
    const p = await renderPrompt(body.tomato_prompt.name, body.tomato_prompt.variables ?? {}, body.tomato_prompt.version);
    if (!p) return errorResponse(404, `Prompt '${body.tomato_prompt.name}' not found`, "prompt_not_found");
    messages = [{ role: "system", content: p.text }, ...messages];
    trace.prompt_name = p.name;
    trace.prompt_version = p.version;
  }

  // 5. blocked topics
  const blocked = findBlockedTopic(messages, team.blocked_topics);
  if (blocked) {
    finishTrace({ status: 400, error: `blocked_topic:${blocked}` });
    return errorResponse(400, `This request touches a blocked topic for your team: "${blocked}"`, "blocked_topic");
  }

  // 6. PII redaction before anything leaves the gateway (provider, cache, logs)
  messages = redactMessages(messages);
  const lastUser = messageText([...messages].reverse().find((m: any) => m.role === "user"));
  trace.input_preview = redact(lastUser).slice(0, 300);

  // 7. JSON schema output: ask for JSON, validate later
  const schema = body.response_format?.type === "json_schema" ? body.response_format.json_schema?.schema : null;
  const upstream: any = { ...body, messages };
  delete upstream.tomato_prompt;
  if (schema) {
    upstream.response_format = { type: "json_object" };
    upstream.messages = [
      { role: "system", content: `Reply ONLY with a JSON object that matches this JSON schema:\n${JSON.stringify(schema)}` },
      ...messages,
    ];
  }

  // 8. semantic cache (not for tool calls)
  const cacheable =
    team.cache_enabled && !body.tools && headers.get("x-tomato-cache") !== "skip" && messages.at(-1)?.role === "user";
  const ctxHash = cacheable ? contextHash({ ...body, messages }) : "";
  let embedding: { model: string; vector: number[] } | null = null;
  let embedMs = 0;
  if (cacheable) {
    const e0 = Date.now();
    try {
      const look = await cacheLookup(team, ctxHash, lastUser);
      embedMs = Date.now() - e0;
      embedding = { model: look.model, vector: look.vector };
      if (look.hit) {
        const cached = { ...look.hit, id: "chatcmpl-" + requestId, created: Math.floor(Date.now() / 1000) };
        finishTrace({
          status: 200,
          cache_hit: true,
          provider: "cache",
          model: cached.model,
          output_preview: redact(cached.choices?.[0]?.message?.content ?? "").slice(0, 300),
          overhead_ms: Date.now() - t0 - embedMs,
        });
        const h = { "X-Tomato-Cache": "hit", "X-Tomato-Request-Id": requestId };
        return body.stream ? sseFromCompletion(cached, h) : Response.json(cached, { headers: h });
      }
    } catch (e: any) {
      console.error("cache lookup failed", e.message);
    }
  }

  // 9. route + call providers
  const models = pickModels(body.model, policy);
  if (!models.length) return errorResponse(503, "No LLM providers configured", "no_providers");
  const chaos = parseChaos(headers.get("x-tomato-chaos"));
  const overheadMs = Date.now() - t0 - embedMs;
  const providerStart = Date.now();
  const result = await callWithFallback(models, upstream, chaos);

  if (!result.ok) {
    const status = result.res?.status ?? 503;
    const detail = result.res ? await result.res.text() : "";
    finishTrace({ status, error: detail.slice(0, 300) || "all_providers_failed", attempts: result.attempts, fallback: true });
    if (result.res) {
      return new Response(detail, { status, headers: { "Content-Type": "application/json" } });
    }
    return errorResponse(503, "All providers failed: " + JSON.stringify(result.attempts), "all_providers_failed");
  }

  const { model, attempts, fallback } = result;
  trace.provider = model.provider;
  trace.model = model.id;
  trace.attempts = attempts;
  trace.fallback = fallback;
  trace.overhead_ms = overheadMs;

  const respHeaders: Record<string, string> = {
    "X-Tomato-Request-Id": requestId,
    "X-Tomato-Provider": model.provider,
    "X-Tomato-Model": model.id,
    "X-Tomato-Fallback": String(fallback),
    "X-Tomato-Cache": cacheable ? "miss" : "skip",
    "X-Tomato-Overhead-Ms": String(overheadMs),
  };

  // After the response is done: count usage, charge the team, trace, cache.
  const finalize = async (usage: { prompt_tokens: number; completion_tokens: number }, completion: any, extra = {}) => {
    const cost = costInr(model, usage.prompt_tokens, usage.completion_tokens);
    await q(`UPDATE teams SET spent_inr = spent_inr + $1, tokens_used = tokens_used + $2 WHERE id = $3`, [
      cost,
      usage.prompt_tokens + usage.completion_tokens,
      team.id,
    ]).catch((e) => console.error("budget update failed", e.message));
    const content: string = completion?.choices?.[0]?.message?.content ?? "";
    finishTrace({
      status: 200,
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      cost_inr: cost,
      output_preview: redact(content).slice(0, 300),
      provider_ms: Date.now() - providerStart,
      ...extra,
    });
    const hasTools = completion?.choices?.[0]?.message?.tool_calls?.length;
    if (cacheable && embedding && content && !hasTools && !(extra as any).schema_invalid) {
      cacheStore(team, ctxHash, lastUser, embedding, completion).catch((e) => console.error("cache store failed", e.message));
    }
  };

  // 10a. streaming: pass provider SSE bytes straight through, read usage on the way
  if (body.stream) {
    return new Response(passThroughStream(result.res, finalize, model), {
      headers: { ...respHeaders, "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
    });
  }

  // 10b. JSON response (+ schema validation with one repair retry)
  let completion = await result.res.json();
  const usage = {
    prompt_tokens: completion.usage?.prompt_tokens ?? 0,
    completion_tokens: completion.usage?.completion_tokens ?? 0,
  };
  let schemaStatus = "";
  if (schema) {
    const text = completion.choices?.[0]?.message?.content ?? "";
    const check = validateJson(text, schema);
    if (check.ok) {
      schemaStatus = "valid";
    } else {
      // one repair retry: show the model its output and the validation error
      const repairBody = {
        ...upstream,
        messages: [
          ...upstream.messages,
          { role: "assistant", content: text },
          { role: "user", content: `Your JSON was invalid: ${check.error}. Return ONLY the corrected JSON object.` },
        ],
      };
      const repair = await callWithFallback([model, ...models.filter((m) => m !== model)], repairBody, chaos);
      if (repair.ok) {
        const fixed = await repair.res.json();
        usage.prompt_tokens += fixed.usage?.prompt_tokens ?? 0;
        usage.completion_tokens += fixed.usage?.completion_tokens ?? 0;
        const fixedText = fixed.choices?.[0]?.message?.content ?? "";
        schemaStatus = validateJson(fixedText, schema).ok ? "repaired" : "invalid";
        completion = fixed;
      } else {
        schemaStatus = "invalid";
      }
    }
    const msg = completion.choices?.[0]?.message;
    if (msg?.content) msg.content = stripFences(msg.content);
    respHeaders["X-Tomato-Schema"] = schemaStatus;
  }
  completion.usage = { ...completion.usage, ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens };
  await finalize(usage, completion, { schema: schemaStatus || undefined, schema_invalid: schemaStatus === "invalid" });
  return Response.json(completion, { headers: respHeaders });
}

// ---------- streaming helpers ----------
function passThroughStream(
  res: Response,
  finalize: (usage: { prompt_tokens: number; completion_tokens: number }, completion: any) => Promise<void>,
  model: ModelInfo,
) {
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let toolCalls = false;
  let usage: { prompt_tokens: number; completion_tokens: number } | null = null;
  const reader = res.body!.getReader();

  const readLines = (text: string) => {
    buffer += text;
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (!data || data === "[DONE]") continue;
      try {
        const chunk = JSON.parse(data);
        const delta = chunk.choices?.[0]?.delta;
        if (delta?.content) content += delta.content;
        if (delta?.tool_calls) toolCalls = true;
        const u = chunk.usage ?? chunk.x_groq?.usage;
        if (u) usage = { prompt_tokens: u.prompt_tokens ?? 0, completion_tokens: u.completion_tokens ?? 0 };
      } catch {
        // partial or non-JSON line, ignore
      }
    }
  };

  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        const finalUsage = usage ?? { prompt_tokens: 0, completion_tokens: Math.ceil(content.length / 4) };
        const completion = {
          id: "chatcmpl-stream",
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: model.id,
          choices: [{ index: 0, message: { role: "assistant", content: toolCalls ? null : content, ...(toolCalls ? { tool_calls: [{}] } : {}) }, finish_reason: toolCalls ? "tool_calls" : "stop" }],
        };
        finalize(finalUsage, completion).catch((e) => console.error("finalize failed", e.message));
        return;
      }
      readLines(decoder.decode(value, { stream: true }));
      controller.enqueue(value);
    },
    cancel() {
      reader.cancel().catch(() => {});
    },
  });
}

/** Turn a stored (non-stream) completion into SSE chunks, used for cache hits on stream requests. */
function sseFromCompletion(c: any, headers: Record<string, string>) {
  const enc = new TextEncoder();
  const base = { id: c.id, object: "chat.completion.chunk", created: c.created, model: c.model };
  const text = c.choices?.[0]?.message?.content ?? "";
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { ...base, choices: [], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } },
  ];
  const body = chunks.map((x) => `data: ${JSON.stringify(x)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(enc.encode(body), {
    headers: { ...headers, "Content-Type": "text/event-stream", "Cache-Control": "no-cache" },
  });
}

// ---------- mock provider (for load tests and offline dev) ----------
async function mockProvider(body: any): Promise<Response> {
  const delay = Number(process.env.MOCK_LATENCY_MS || 200);
  const last = body.messages.at(-1);
  const wantsTool = body.tools?.length && last?.role !== "tool";
  let text = `Mock answer to: ${messageText(last).slice(0, 80)}`;
  if (body.response_format?.type === "json_object") {
    // First answer is deliberately not JSON so the repair retry gets exercised; the repair returns valid JSON.
    const schemaMsg = messageText(body.messages[0]);
    const schema = JSON.parse(schemaMsg.slice(schemaMsg.indexOf("\n") + 1) || "{}");
    text = messageText(last).startsWith("Your JSON was invalid") ? JSON.stringify(sampleFromSchema(schema)) : "Sure, here you go!";
  }
  const id = "chatcmpl-mock-" + Date.now();
  const created = Math.floor(Date.now() / 1000);
  const toolCall = wantsTool
    ? [{ id: "call_mock", type: "function", function: { name: body.tools[0].function.name, arguments: JSON.stringify(mockArgs(body)) } }]
    : undefined;
  const usage = { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 };

  if (!body.stream) {
    await sleep(delay);
    return Response.json({
      id,
      object: "chat.completion",
      created,
      model: "mock-1",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: wantsTool ? null : text, ...(toolCall ? { tool_calls: toolCall } : {}) },
          finish_reason: wantsTool ? "tool_calls" : "stop",
        },
      ],
      usage,
    });
  }

  const enc = new TextEncoder();
  const words = text.split(" ");
  const stream = new ReadableStream({
    async start(controller) {
      const send = (o: unknown) => controller.enqueue(enc.encode(`data: ${JSON.stringify(o)}\n\n`));
      const base = { id, object: "chat.completion.chunk", created, model: "mock-1" };
      if (toolCall) {
        await sleep(delay);
        send({ ...base, choices: [{ index: 0, delta: { role: "assistant", tool_calls: [{ index: 0, ...toolCall[0] }] }, finish_reason: null }] });
      } else {
        for (const w of words) {
          await sleep(delay / words.length);
          send({ ...base, choices: [{ index: 0, delta: { content: w + " " }, finish_reason: null }] });
        }
      }
      send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: toolCall ? "tool_calls" : "stop" }] });
      send({ ...base, choices: [], usage });
      controller.enqueue(enc.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, { headers: { "Content-Type": "text/event-stream" } });
}

/** Fill an "order_id" argument from the conversation so the agent demo works offline. */
function mockArgs(body: any) {
  const order = body.messages.map(messageText).join(" ").match(/ORD-\d+/i)?.[0];
  return order ? { order_id: order, reason: "mock" } : {};
}

function sampleFromSchema(schema: any): any {
  if (schema?.type === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(schema.properties ?? {})) out[k] = sampleFromSchema(v);
    return out;
  }
  if (schema?.type === "array") return [];
  if (schema?.type === "boolean") return true;
  if (schema?.type === "number" || schema?.type === "integer") return 1;
  if (schema?.enum) return schema.enum[0];
  return "mock";
}

export { mockEnabled };
