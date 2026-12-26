import { createHash, randomBytes } from "node:crypto";

export const SCHEMA_SQL = `
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS teams (
  id            SERIAL PRIMARY KEY,
  name          TEXT NOT NULL,
  rpm           INT,                       -- requests per minute per key (NULL = default)
  budget_inr    NUMERIC,                   -- NULL = unlimited
  token_budget  BIGINT,                    -- NULL = unlimited
  spent_inr     NUMERIC NOT NULL DEFAULT 0,
  tokens_used   BIGINT  NOT NULL DEFAULT 0,
  blocked_topics TEXT[] NOT NULL DEFAULT '{}',
  policy        TEXT NOT NULL DEFAULT 'cheapest',   -- cheapest | fastest | quality
  routes        JSONB NOT NULL DEFAULT '{}',        -- {"refunds": "quality"} per-route policy
  cache_enabled BOOLEAN NOT NULL DEFAULT true,
  cache_threshold REAL NOT NULL DEFAULT 0.92,
  cache_ttl_sec INT NOT NULL DEFAULT 3600,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_keys (
  key_hash   TEXT PRIMARY KEY,
  key_prefix TEXT NOT NULL,
  team_id    INT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Async trace pipeline: gateway inserts here (not awaited), worker moves rows to traces.
CREATE TABLE IF NOT EXISTS trace_queue (
  id      BIGSERIAL PRIMARY KEY,
  payload JSONB NOT NULL
);

CREATE TABLE IF NOT EXISTS traces (
  id               BIGSERIAL PRIMARY KEY,
  request_id       TEXT,
  team_id          INT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  route            TEXT,
  policy           TEXT,
  model_requested  TEXT,
  provider         TEXT,
  model            TEXT,
  status           INT,
  error            TEXT,
  prompt_tokens    INT DEFAULT 0,
  completion_tokens INT DEFAULT 0,
  cost_inr         NUMERIC DEFAULT 0,
  latency_ms       INT,
  overhead_ms      INT,
  cache_hit        BOOLEAN DEFAULT false,
  fallback         BOOLEAN DEFAULT false,
  attempts         JSONB,
  stream           BOOLEAN DEFAULT false,
  prompt_name      TEXT,
  prompt_version   INT,
  input_preview    TEXT,
  output_preview   TEXT
);
CREATE INDEX IF NOT EXISTS traces_team_time ON traces(team_id, created_at);

CREATE TABLE IF NOT EXISTS cache_entries (
  id          BIGSERIAL PRIMARY KEY,
  team_id     INT NOT NULL,
  ctx_hash    TEXT NOT NULL,
  embed_model TEXT NOT NULL,
  embedding   vector NOT NULL,
  prompt      TEXT NOT NULL,
  response    JSONB NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS cache_lookup ON cache_entries(team_id, ctx_hash);

CREATE TABLE IF NOT EXISTS prompts (
  name           TEXT PRIMARY KEY,
  active_version INT NOT NULL
);
CREATE TABLE IF NOT EXISTS prompt_versions (
  name       TEXT NOT NULL,
  version    INT NOT NULL,
  template   TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (name, version)
);

CREATE TABLE IF NOT EXISTS eval_datasets (
  name  TEXT PRIMARY KEY,
  items JSONB NOT NULL     -- [{ "variables": {}, "input": "...", "expected": "..." }]
);
CREATE TABLE IF NOT EXISTS eval_runs (
  id           SERIAL PRIMARY KEY,
  prompt_name  TEXT NOT NULL,
  dataset_name TEXT NOT NULL,
  versions     JSONB NOT NULL,
  models       JSONB NOT NULL,
  status       TEXT NOT NULL DEFAULT 'queued',  -- queued | running | done | failed
  results      JSONB,
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at  TIMESTAMPTZ
);

-- Mock data for the reference refund agent
CREATE TABLE IF NOT EXISTS orders (
  id           TEXT PRIMARY KEY,
  customer     TEXT NOT NULL,
  item         TEXT NOT NULL,
  amount_inr   NUMERIC NOT NULL,
  status       TEXT NOT NULL,          -- delivered | in_transit | cancelled
  delivered_at TIMESTAMPTZ,
  refund_status TEXT NOT NULL DEFAULT 'none'  -- none | refunded | escalated
);
`;

export function hashKey(key: string) {
  return createHash("sha256").update(key).digest("hex");
}

export function newApiKey() {
  return "tmt_" + randomBytes(20).toString("hex");
}

type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }> };

export async function createTeam(
  db: Db,
  t: { name: string; rpm?: number | null; budget_inr?: number | null; blocked_topics?: string[]; policy?: string },
) {
  const team = (
    await db.query(
      `INSERT INTO teams (name, rpm, budget_inr, blocked_topics, policy) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [t.name, t.rpm ?? null, t.budget_inr ?? null, t.blocked_topics ?? [], t.policy ?? "cheapest"],
    )
  ).rows[0];
  const key = newApiKey();
  await db.query(`INSERT INTO api_keys (key_hash, key_prefix, team_id) VALUES ($1,$2,$3)`, [
    hashKey(key),
    key.slice(0, 10),
    team.id,
  ]);
  return { team_id: team.id as number, api_key: key };
}

const REFUND_V1 = `You are Tomato's refund support agent for customer {{customer_name}}.
Use the tools to look up the order and the refund policy before answering.
Only issue a refund when check_refund_policy says it is eligible. Otherwise explain why.
Keep replies short.`;

const REFUND_V2 = `You are Tomato's refund support agent. Customer: {{customer_name}}.
Steps: 1) call get_order, 2) call check_refund_policy, 3) if eligible and amount <= 2000 INR call issue_refund,
4) if amount > 2000 INR or the customer is angry or mentions legal action, call escalate_to_human.
Never invent order details. Reply in 1-3 short sentences and always state the final decision.`;

const QA_V1 = `Answer the customer's question about Tomato's refund policy.
Policy: refunds allowed within {{window_days}} days of delivery. Refunds above 2000 INR need human review. Cancelled orders are refunded automatically.`;

const QA_V2 = `You are a precise support assistant. Use ONLY this policy:
- Refund window: {{window_days}} days after delivery.
- Refunds above 2000 INR go to a human reviewer.
- Cancelled orders are refunded automatically within 5 days.
Answer in one sentence and include the key number from the policy.`;

export async function seed(db: Db) {
  const done = (await db.query(`SELECT value FROM settings WHERE key='seeded'`)).rows[0];
  if (done) return;

  const agent = await createTeam(db, { name: "refund-agent", rpm: 120, policy: "quality" });
  const evals = await createTeam(db, { name: "eval-runner", rpm: 600 });
  await db.query(`INSERT INTO settings (key, value) VALUES ('agent_api_key',$1), ('eval_api_key',$2)`, [
    agent.api_key,
    evals.api_key,
  ]);
  await db.query(`UPDATE teams SET cache_enabled=false WHERE id=$1`, [evals.team_id]);

  for (const [name, versions] of [
    ["refund-agent", [REFUND_V1, REFUND_V2]],
    ["refund-qa", [QA_V1, QA_V2]],
  ] as const) {
    await db.query(`INSERT INTO prompts (name, active_version) VALUES ($1, 1) ON CONFLICT DO NOTHING`, [name]);
    for (let i = 0; i < versions.length; i++) {
      await db.query(
        `INSERT INTO prompt_versions (name, version, template) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [name, i + 1, versions[i]],
      );
    }
  }

  const items = [
    { variables: { window_days: 7 }, input: "How many days do I have to ask for a refund?", expected: "7" },
    { variables: { window_days: 7 }, input: "My refund is 3500 rupees. Is it automatic?", expected: "human" },
    { variables: { window_days: 10 }, input: "What is the refund window?", expected: "10" },
    { variables: { window_days: 7 }, input: "I cancelled my order. Do I get money back?", expected: "automatic" },
    { variables: { window_days: 14 }, input: "Delivered 12 days ago, can I still get a refund?", expected: "yes" },
    { variables: { window_days: 7 }, input: "Who approves a 5000 INR refund?", expected: "human" },
  ];
  await db.query(`INSERT INTO eval_datasets (name, items) VALUES ('refund-qa', $1) ON CONFLICT DO NOTHING`, [
    JSON.stringify(items),
  ]);

  const day = 24 * 3600 * 1000;
  const now = Date.now();
  const orders = [
    ["ORD-1001", "Asha", "Wireless earbuds", 1499, "delivered", now - 2 * day],
    ["ORD-1002", "Rahul", "Smart watch", 4999, "delivered", now - 3 * day],
    ["ORD-1003", "Meera", "Phone case", 399, "delivered", now - 20 * day],
    ["ORD-1004", "Vikram", "Bluetooth speaker", 2499, "in_transit", null],
    ["ORD-1005", "Priya", "Desk lamp", 899, "cancelled", null],
    ["ORD-1006", "Asha", "Laptop stand", 1799, "delivered", now - 6 * day],
  ];
  for (const o of orders) {
    await db.query(
      `INSERT INTO orders (id, customer, item, amount_inr, status, delivered_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [o[0], o[1], o[2], o[3], o[4], o[5] ? new Date(o[5] as number).toISOString() : null],
    );
  }
  await db.query(`INSERT INTO settings (key, value) VALUES ('seeded','1')`);
}
