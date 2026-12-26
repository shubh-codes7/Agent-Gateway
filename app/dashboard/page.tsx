import { connection } from "next/server";
import { overall, recentTraces, teamStats } from "@/lib/metrics";
import { allBreakers } from "@/lib/breaker";

const ms = (v: any) => (v === null || v === undefined ? "–" : `${Math.round(Number(v))} ms`);
const inr = (v: any) => `₹${Number(v ?? 0).toFixed(4)}`;

export default async function Dashboard(props: { searchParams: Promise<{ team?: string }> }) {
  await connection();
  const { team } = await props.searchParams;
  const [o, teams, traces] = await Promise.all([overall(24), teamStats(24), recentTraces(50, team ? Number(team) : undefined)]);
  const maxSpend = Math.max(0.000001, ...teams.map((t: any) => Number(t.spend_inr)));

  return (
    <>
      <h1>Observability (last 24h)</h1>
      <div className="stats">
        <div className="stat"><b>{o.requests}</b>requests</div>
        <div className="stat"><b>{ms(o.p50_ms)}</b>p50 latency</div>
        <div className="stat"><b>{ms(o.p95_ms)}</b>p95 latency</div>
        <div className="stat"><b>{o.error_rate_pct}%</b>error rate</div>
        <div className="stat"><b>{o.cache_hit_pct}%</b>cache hit rate</div>
        <div className="stat"><b>{inr(o.spend_inr)}</b>spend</div>
      </div>

      <h2>By team</h2>
      <table>
        <thead>
          <tr>
            <th>Team</th><th>Requests</th><th>p50</th><th>p95</th><th>p95 gateway overhead</th><th>Errors</th>
            <th>Cache hits</th><th>Fallbacks</th><th>Tokens</th><th>Spend</th>
          </tr>
        </thead>
        <tbody>
          {teams.map((t: any) => (
            <tr key={t.team_id}>
              <td><a href={`/dashboard?team=${t.team_id}`}>{t.name}</a></td>
              <td>{t.requests}</td>
              <td>{ms(t.p50_ms)}</td>
              <td>{ms(t.p95_ms)}</td>
              <td>{ms(t.p95_overhead_ms)}</td>
              <td>{t.error_rate_pct}%</td>
              <td>{t.cache_hit_pct}%</td>
              <td>{t.fallbacks}</td>
              <td>{t.tokens}</td>
              <td>
                <span className="bar" style={{ width: `${(Number(t.spend_inr) / maxSpend) * 120}px` }} /> {inr(t.spend_inr)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>Circuit breakers</h2>
      <p>
        {allBreakers().length === 0 && <span className="muted">No provider calls yet.</span>}
        {allBreakers().map((b) => (
          <span key={b.provider} style={{ marginRight: 16 }}>
            {b.provider}: <b className={b.state === "closed" ? "ok" : "bad"}>{b.state}</b> ({b.failures} failures)
          </span>
        ))}
      </p>

      <h2>Recent traces {team && <a href="/dashboard">(show all)</a>}</h2>
      <table>
        <thead>
          <tr>
            <th>Time</th><th>Team</th><th>Route / policy</th><th>Provider / model</th><th>Status</th><th>Tokens</th>
            <th>₹</th><th>Latency</th><th>Cache</th><th>Fallback</th><th>Input (redacted)</th>
          </tr>
        </thead>
        <tbody>
          {traces.map((t: any) => (
            <tr key={t.id}>
              <td>{new Date(t.created_at).toLocaleTimeString()}</td>
              <td>{t.team_name}</td>
              <td>{t.route} / {t.policy}{t.prompt_name && <div className="muted">{t.prompt_name} v{t.prompt_version}</div>}</td>
              <td>{t.provider ?? "–"}<div className="muted">{t.model}</div></td>
              <td className={t.status >= 400 ? "bad" : "ok"}>{t.status}{t.error && <div className="muted">{String(t.error).slice(0, 60)}</div>}</td>
              <td>{t.prompt_tokens}+{t.completion_tokens}</td>
              <td>{Number(t.cost_inr ?? 0).toFixed(5)}</td>
              <td>{ms(t.latency_ms)}</td>
              <td>{t.cache_hit ? "hit" : ""}</td>
              <td title={JSON.stringify(t.attempts)}>{t.fallback ? "yes" : ""}</td>
              <td className="muted">{String(t.input_preview ?? "").slice(0, 80)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
