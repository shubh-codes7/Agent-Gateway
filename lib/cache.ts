// Semantic cache: embed the last user message, look for a close match from the SAME team
// with the SAME conversation context. Stored in Postgres with pgvector.
import { createHash } from "node:crypto";
import { q, q1 } from "./db";

const EMBED_DIMS = 256;

// ----- embeddings -----
// Uses Gemini embeddings when GEMINI_API_KEY is set, else a local hashed bag-of-words vector.
export async function embed(text: string): Promise<{ model: string; vector: number[] }> {
  const key = process.env.GEMINI_API_KEY;
  if (key) {
    try {
      const model = process.env.GEMINI_EMBED_MODEL || "gemini-embedding-001";
      const res = await fetch("https://generativelanguage.googleapis.com/v1beta/openai/embeddings", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({ model, input: text }),
        signal: AbortSignal.timeout(5000),
      });
      if (res.ok) {
        const data = await res.json();
        return { model, vector: data.data[0].embedding };
      }
    } catch {
      // fall through to the local embedding
    }
  }
  return { model: "local-hash", vector: localEmbed(text) };
}

function localEmbed(text: string): number[] {
  const v = new Array(EMBED_DIMS).fill(0);
  const words = text.toLowerCase().match(/[a-z0-9\u0900-\u097f]+/g) ?? [];
  for (const w of words) {
    const h = createHash("md5").update(w).digest();
    v[h[0] % EMBED_DIMS] += 1;
  }
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

// ----- cache key parts -----
/** Hash of everything except the last user message: model, prompt, system/previous messages, format. */
export function contextHash(body: any): string {
  const msgs = body.messages ?? [];
  const ctx = {
    model: body.model,
    prompt: body.tomato_prompt ?? null,
    previous: msgs.slice(0, -1),
    response_format: body.response_format ?? null,
  };
  return createHash("sha256").update(JSON.stringify(ctx)).digest("hex");
}

/** Numbers in the question must match exactly ("order 123" must never get the answer for "order 124"). */
function numbers(text: string) {
  return (text.match(/\d+/g) ?? []).join(",");
}

export type CacheTeam = { id: number; cache_threshold: number; cache_ttl_sec: number };

export async function cacheLookup(team: CacheTeam, ctxHash: string, query: string) {
  const { model, vector } = await embed(query);
  const row = await q1(
    `SELECT prompt, response, 1 - (embedding <=> $1::vector) AS similarity
       FROM cache_entries
      WHERE team_id = $2 AND ctx_hash = $3 AND embed_model = $4 AND expires_at > now()
      ORDER BY embedding <=> $1::vector
      LIMIT 1`,
    [JSON.stringify(vector), team.id, ctxHash, model],
  );
  const ok = row && Number(row.similarity) >= team.cache_threshold && numbers(row.prompt) === numbers(query);
  return { hit: ok ? row!.response : null, model, vector, similarity: row ? Number(row.similarity) : null };
}

export async function cacheStore(
  team: CacheTeam,
  ctxHash: string,
  query: string,
  embedding: { model: string; vector: number[] },
  response: unknown,
) {
  await q(
    `INSERT INTO cache_entries (team_id, ctx_hash, embed_model, embedding, prompt, response, expires_at)
     VALUES ($1, $2, $3, $4::vector, $5, $6, now() + make_interval(secs => $7))`,
    [team.id, ctxHash, embedding.model, JSON.stringify(embedding.vector), query, JSON.stringify(response), team.cache_ttl_sec],
  );
}
