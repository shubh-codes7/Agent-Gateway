import { q } from "./db";

/** Per-team stats from the traces table: p50/p95 latency, error rate, spend, cache hit rate. */
export async function teamStats(hours = 24) {
  return q(
    `SELECT t.id AS team_id, t.name,
            COUNT(tr.id)::int AS requests,
            COALESCE(ROUND(AVG(CASE WHEN tr.status >= 400 THEN 1.0 ELSE 0 END) * 100, 1), 0) AS error_rate_pct,
            COALESCE(ROUND(AVG(CASE WHEN tr.cache_hit THEN 1.0 ELSE 0 END) * 100, 1), 0) AS cache_hit_pct,
            COALESCE(SUM(CASE WHEN tr.fallback THEN 1 ELSE 0 END), 0)::int AS fallbacks,
            percentile_cont(0.5) WITHIN GROUP (ORDER BY tr.latency_ms) AS p50_ms,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY tr.latency_ms) AS p95_ms,
            percentile_cont(0.95) WITHIN GROUP (ORDER BY tr.overhead_ms) AS p95_overhead_ms,
            COALESCE(SUM(tr.cost_inr), 0) AS spend_inr,
            COALESCE(SUM(tr.prompt_tokens + tr.completion_tokens), 0)::bigint AS tokens
       FROM teams t
       LEFT JOIN traces tr ON tr.team_id = t.id AND tr.created_at > now() - make_interval(hours => $1)
      GROUP BY t.id, t.name
      ORDER BY spend_inr DESC, requests DESC`,
    [hours],
  );
}

export async function overall(hours = 24) {
  return (
    await q(
      `SELECT COUNT(*)::int AS requests,
              COALESCE(ROUND(AVG(CASE WHEN status >= 400 THEN 1.0 ELSE 0 END) * 100, 1), 0) AS error_rate_pct,
              COALESCE(ROUND(AVG(CASE WHEN cache_hit THEN 1.0 ELSE 0 END) * 100, 1), 0) AS cache_hit_pct,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY latency_ms) AS p50_ms,
              percentile_cont(0.95) WITHIN GROUP (ORDER BY latency_ms) AS p95_ms,
              COALESCE(SUM(cost_inr), 0) AS spend_inr
         FROM traces WHERE created_at > now() - make_interval(hours => $1)`,
      [hours],
    )
  )[0];
}

export async function recentTraces(limit = 50, teamId?: number) {
  return q(
    `SELECT tr.*, t.name AS team_name FROM traces tr LEFT JOIN teams t ON t.id = tr.team_id
      ${teamId ? "WHERE tr.team_id = $2" : ""}
      ORDER BY tr.id DESC LIMIT $1`,
    teamId ? [limit, teamId] : [limit],
  );
}
