# 🍅 Tomato AI Platform: the LLM gateway

An OpenAI-compatible LLM gateway for Tomato's product teams, with routing, fallbacks, a circuit breaker, a semantic cache,
guardrails, budgets, a prompt registry, evals, async tracing and a dashboard. A refund agent runs on top of it.

Built with **Next.js 16 (App Router, TypeScript)** and **Postgres + pgvector**. Nothing else is required: no Docker and no Redis.

- Live: https://agent-gateway-zliz.onrender.com/ 
   id: admin | password: channel
- Architecture: [ARCHITECTURE.md](ARCHITECTURE.md)

## Quick start (local)

```bash
npm install
cp .env.example .env        # add GROQ_API_KEY and GEMINI_API_KEY (both have free tiers)
npm run build && npm start  # http://localhost:3000
```

With no `DATABASE_URL`, the app uses embedded Postgres (PGlite) stored in `./.pglite`. With no provider keys, it runs on the built-in `mock` provider.

```bash
npm test                                   # unit tests (breaker, PII, schema, prompt variables)
BASE_URL=http://localhost:3000 npm run smoke     # 19 end-to-end checks against a running server
BASE_URL=http://localhost:3000 npm run loadtest  # 50 concurrent streams (needs ENABLE_MOCK_PROVIDER=1)
```

## Deploy (free: Render + Neon)

1. Create a free Postgres database on Neon and copy its connection string. pgvector is enabled automatically by the schema.
2. Create a Render **Web Service** from this repo:
   - Build: `npm ci && npm run build`
   - Start: `npm start`
   - Env: `DATABASE_URL`, `GROQ_API_KEY`, `GEMINI_API_KEY`, `EVAL_HOOKS=1`, `ADMIN_USER`, `ADMIN_PASSWORD`
3. Render's free tier sleeps after 15 idle minutes. Point a free uptime pinger (for example cron-job.org) at `/v1/models` every 10 minutes to keep it awake.

The worker runs inside the web process by default, so one service is enough. To run it separately, set `RUN_WORKER=separate` on the web service and run `npm run worker` as a second service.

## Test logins

| What | How |
|---|---|
| Admin UI (`/dashboard`, `/admin`, `/prompts`, `/agent`) | Basic auth, `ADMIN_USER` / `ADMIN_PASSWORD` (local default `admin` / `tomato`) |
| Gateway | `Authorization: Bearer <team key>`. Create a team on `/admin` or with `POST /api/eval/team` |

## Required contract

| Endpoint / header | Notes |
|---|---|
| `POST /v1/chat/completions` | OpenAI-compatible; `stream: true` (SSE) and `tools` supported |
| `Authorization: Bearer <key>` | per-team API keys (stored as SHA-256 hashes) |
| `X-Tomato-Chaos: fail-provider=<name>` | treats that provider as failing for this request (comma-separate several) |
| `POST /api/eval/team` | `{"rpm","budget_inr","blocked_topics"}` → `{"api_key"}`. Needs `EVAL_HOOKS=1` |
| `GET /api/eval/providers` | `{"providers": [...]}`: the names the chaos header accepts |
| `"model": "auto"` or any unknown model | routed by the team's policy |

Extras: `model: "auto:cheapest" | "auto:fastest" | "auto:quality"`, header `X-Tomato-Policy`, header `X-Tomato-Route`
(per-route policy from the team's `routes` map), header `X-Tomato-Cache: skip`, body `tomato_prompt: {name, version?, variables}`.
Response headers: `X-Tomato-Provider`, `X-Tomato-Model`, `X-Tomato-Fallback`, `X-Tomato-Cache`, `X-Tomato-Schema`, `X-Tomato-Overhead-Ms`.

## Feature status

| # | Requirement | Status | Where |
|---|---|---|---|
| M1 | Chat completions, SSE streaming, tool calls, 2+ providers, per-team keys | ✅ | `lib/gateway.ts`, `lib/providers.ts` |
| M2 | Policies (cheapest / fastest / quality, per route), retries + backoff, fallback on 429/5xx/timeout, circuit breaker, chaos header | ✅ | `lib/gateway.ts`, `lib/breaker.ts` |
| M3 | Per-team ₹ and token budgets, per-key RPM, clear 429s, usage from provider token counts | ✅ | `lib/gateway.ts`, `lib/limits.ts` |
| M4 | Embedding-based semantic cache, threshold + TTL per team, team isolation, hit-rate metric | ✅ | `lib/cache.ts`, dashboard |
| M5 | PII redaction (phone, email, Aadhaar, PAN) before provider and in logs; blocked topics; JSON-schema validation + 1 repair retry | ✅ | `lib/guardrails.ts` |
| M6 | Versioned prompts with variables, eval datasets, v1 vs v2 × 2 models (accuracy, latency, cost), promote without deploy | ✅ | `lib/prompts.ts`, `lib/worker.ts`, `/prompts` |
| M7 | Trace per request via async queue; dashboard with p50/p95, error rate, spend by team | ✅ | `lib/worker.ts`, `/dashboard` |
| M8 | Refund agent with tools on a mock orders DB, through the gateway, traces visible | ✅ | `lib/agent.ts`, `/agent` |
| G1 | Admin UI for teams, keys, budgets, policies | ✅ | `/admin` |
| G2 | Load test, 50 concurrent streams, overhead p95 < 50 ms | ✅ | `scripts/loadtest.ts` (results below) |
| G3 | Shadow traffic | ❌ not built | |
| Bonus | MCP server, A/B routing, Hindi PII | ❌ not built | |

## Load test (G2)

Local run (Windows laptop, embedded PGlite, mock provider with a fixed 150 ms delay, cache skipped):

```
requests: 200 (50 concurrent streams x 4 rounds), ok: 200, 168.5 req/s
gateway overhead (provider time excluded): p50 1 ms, p95 1 ms, max 3 ms
end-to-end total (incl. mock provider): p50 297 ms, p95 304 ms
```

Overhead is measured inside the gateway as "request received → provider call starts", minus embedding time. It is returned in `X-Tomato-Overhead-Ms` and stored on every trace.

## AI usage log

| Where | Tool | What it did | What I checked or changed |
|---|---|---|---|
| Planning | Claude (Claude Code) | Read the brief, proposed a minimal single-app architecture | Chose Next.js, Postgres-only (no Redis/Docker) to keep hosting free and simple |
| Gateway, guardrails, cache, worker, UI | Claude Code | Generated the first version of the files in `lib/` and `app/` | Reviewed every file; ran the unit, smoke and load tests |
| Mock provider | Claude Code | Fake provider that returns bad JSON first, so the repair path is exercised | Used it to test budgets and schema repair offline |
| Tests | Claude Code | `scripts/unit.ts`, `scripts/smoke.ts`, `scripts/loadtest.ts` | All pass locally (19/19 smoke checks) |
