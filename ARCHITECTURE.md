# Architecture

## Diagram

```
                       ┌──────────────────────────── Next.js app (one Node process) ───────────────────────────┐
 product team / agent  │                                                                                         │
 ──── POST /v1/chat ──▶│  GATEWAY (data plane, hot path)                                                         │
   Bearer team key     │   auth → rpm limit → budget → prompt registry → blocked topics → PII redaction          │
                       │   → semantic cache → pick models by policy → call provider (retry, backoff,             │──▶ Groq
                       │     fallback, circuit breaker, chaos hook) → stream / JSON back ◀── hot path ends here   │──▶ Gemini
                       │   after response: charge team, INSERT trace_queue (not awaited), store cache entry      │──▶ mock
                       │                                                                                         │
 admin (basic auth) ──▶│  CONTROL PLANE + ADMIN UI: /admin /dashboard /prompts /api/teams /api/prompts /api/evals │
                       │                                                                                         │
                       │  WORKER (background loops, started by instrumentation.ts or `npm run worker`)           │
                       │   • trace loop: trace_queue ──batch──▶ traces                                            │
                       │   • eval loop: queued eval_runs → run versions × models × items through the gateway     │
                       │                                                                                         │
                       │  REFERENCE APP: /agent + /api/agent → OpenAI SDK → /v1 (team "refund-agent", tools)     │
                       └───────────────────────────────────────┬─────────────────────────────────────────────────┘
                                                               │
                                          Postgres + pgvector (Neon in prod, PGlite locally)
            teams · api_keys · trace_queue · traces · cache_entries · prompts · prompt_versions · eval_* · orders
```

The services are separate modules in one deployable. The worker can also run as its own process (`RUN_WORKER=separate` plus `npm run worker`).

## Request flow (hot path)

1. **Auth**: SHA-256 of the bearer key → `api_keys` → `teams` (one indexed query).
2. **Rate limit**: in-memory sliding 60-second window per key. Over the limit returns `429 rate_limit_exceeded` with `Retry-After`.
3. **Budget**: `spent_inr >= budget_inr` or `tokens_used >= token_budget` returns `429 budget_exceeded`.
4. **Prompt registry**: `tomato_prompt` → render the active (or pinned) version → prepend it as the system message.
5. **Blocked topics**: keyword match on user messages returns `400 blocked_topic`.
6. **PII redaction** on every message before it reaches the provider, the cache or the traces.
7. **Semantic cache** (skipped for tool requests).
8. **Routing**: an exact model name goes first; `auto` or an unknown model is ordered by policy. Then fallbacks.
9. **Provider call**: up to 2 tries per model with exponential backoff and jitter. Fall back on 429, 5xx, timeout or network error. A 4xx is returned as-is, because another provider would fail the same way.
10. **Response**: SSE bytes are piped straight through and parsed on the way for usage. JSON responses are validated against the schema and get one repair retry.
11. **After the response**: update the team's spend from provider token counts, push the trace to `trace_queue` (fire and forget), store the cache entry.

**Where the hot path ends:** when the last byte reaches the client. Tracing is an `INSERT` that is never awaited, and the worker does the rest. The budget update is the one write the client waits on, and only for non-streaming responses (a few ms), so the very next request already sees the new spend. For streams it runs after the last chunk.

## Circuit breaker (`lib/breaker.ts`)

- One breaker per provider, held in memory.
- **closed**: calls go through and consecutive failures are counted (429, 5xx, timeout, network error). Any success resets the count.
- **open**: after 3 consecutive failures. The provider is skipped for 30 s, and routing goes straight to the next model.
- **half-open**: after 30 s, exactly one trial request is let through. Success closes the breaker. Failure re-opens it for another 30 s.
- Chaos-header failures do not count, so a test for one request doesn't affect other requests.

## Semantic cache: how it avoids serving a wrong answer

- **Team isolation**: every lookup filters by `team_id`.
- **Same context only**: `ctx_hash` = hash of the requested model, the prompt-registry reference, all earlier messages and the response format. Only the last user message is compared semantically.
- **Strict threshold** (default 0.92 cosine, configurable per team) and a **TTL** (default 1 hour).
- **Numbers must match exactly**: "status of order 1001" never gets the cached answer for "order 1002", even though their embeddings are almost identical.
- **Never cached**: tool-call requests, tool-call answers, schema-invalid answers, and requests sent with `X-Tomato-Cache: skip`.
- Embeddings come from Gemini (`gemini-embedding-001`). Without a Gemini key, a local hashed bag-of-words vector is used. Entries are tagged with their embedding model so vectors from different models are never compared.

## Data model

| Table | Purpose |
|---|---|
| `teams` | rpm, `budget_inr`, `token_budget`, spend counters, `blocked_topics[]`, `policy`, `routes` (route → policy), cache settings |
| `api_keys` | `key_hash` (SHA-256), prefix for display, `team_id` |
| `trace_queue` | async queue: `payload jsonb`, drained in batches by the worker (`DELETE … FOR UPDATE SKIP LOCKED … RETURNING`) |
| `traces` | one row per request: route, policy, provider, model, status, tokens, ₹, latency, overhead, cache_hit, fallback, attempts, redacted previews |
| `cache_entries` | `team_id`, `ctx_hash`, `embed_model`, `embedding vector`, prompt, response, `expires_at` |
| `prompts` / `prompt_versions` | `active_version` pointer and immutable versioned templates |
| `eval_datasets` / `eval_runs` | items `[{variables, input, expected}]`; runs with per (version, model) accuracy, latency, cost |
| `orders` | mock data for the refund agent |
| `settings` | internal keys for the agent and eval teams, seed flag |

## Trade-offs

- **One Next.js app instead of 5 deployables.** It's simpler to build and host for free. The cost is that the gateway, control plane and worker scale together.
- **Postgres as the queue (no Redis or Kafka).** The insert is not awaited, so tracing never blocks a request. It is less throughput than Redis Streams, but it's one less service.
- **In-memory rate limits, breaker and latency stats.** This is correct for a single instance. With several instances, each one would keep its own counters, and the fix would be to move them to Redis.
- **Keyword blocked topics.** Fast and predictable, but they miss paraphrases. An embedding-similarity check would catch more.
- **Schema validation applies to non-streaming requests only.** Streams can't be repaired after bytes have already been sent.
- **Prices** are a static ₹ table in `lib/providers.ts`. Token counts always come from the provider's `usage` field. A stream without usage falls back to an estimate of characters ÷ 4.

## What breaks first at 10x traffic

1. **Provider rate limits**, especially on free tiers. Fallback and the cache absorb some of it, but paid tiers are the real fix.
2. **The Postgres connection pool and single-row writes.** Each request does an auth read, a budget update and a queue insert. Fixes: cache team lookups in memory for a few seconds, batch the budget updates.
3. **The pgvector scan.** There is no ANN index (dimensions vary by embedding model). Fix: one fixed embedding model plus an HNSW index.
4. **The single process.** Run several instances behind a load balancer, and move the rate-limit and breaker state into Redis.
