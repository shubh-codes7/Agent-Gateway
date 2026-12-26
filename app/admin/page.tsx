import { cookies } from "next/headers";
import { q } from "@/lib/db";
import { createTeamAction, newKeyAction, resetSpendAction, updateTeamAction } from "../actions";

export default async function Admin() {
  const newKey = (await cookies()).get("new_key")?.value;
  const teams = await q(`SELECT * FROM teams ORDER BY id`);
  const keys = await q(`SELECT key_prefix, team_id, created_at FROM api_keys ORDER BY created_at`);

  return (
    <>
      <h1>Teams, keys, budgets &amp; policies</h1>
      {newKey && (
        <div className="card">
          <b>New API key (shown once, copy it now):</b> <code>{newKey}</code>
        </div>
      )}

      <div className="card">
        <h3>Create team</h3>
        <form action={createTeamAction}>
          <input name="name" placeholder="team name" required />{" "}
          <input name="rpm" placeholder="rpm per key" size={10} />{" "}
          <input name="budget_inr" placeholder="budget ₹" size={10} />{" "}
          <input name="blocked_topics" placeholder="blocked topics, comma separated" size={30} />{" "}
          <select name="policy">
            <option>cheapest</option>
            <option>fastest</option>
            <option>quality</option>
          </select>{" "}
          <button>Create team + key</button>
        </form>
      </div>

      <table>
        <thead>
          <tr>
            <th>Team</th>
            <th>Spent</th>
            <th>Settings</th>
            <th>Keys</th>
          </tr>
        </thead>
        <tbody>
          {teams.map((t: any) => (
            <tr key={t.id}>
              <td>
                <b>{t.name}</b>
                <div className="muted">id {t.id}</div>
              </td>
              <td>
                ₹{Number(t.spent_inr).toFixed(4)}
                {t.budget_inr !== null && <> / ₹{t.budget_inr}</>}
                <div className="muted">{t.tokens_used} tokens{t.token_budget !== null && <> / {t.token_budget}</>}</div>
                <form action={resetSpendAction}>
                  <input type="hidden" name="id" value={t.id} />
                  <button>Reset spend</button>
                </form>
              </td>
              <td>
                <form action={updateTeamAction}>
                  <input type="hidden" name="id" value={t.id} />
                  rpm <input name="rpm" defaultValue={t.rpm ?? ""} size={5} /> budget ₹{" "}
                  <input name="budget_inr" defaultValue={t.budget_inr ?? ""} size={6} /> token budget{" "}
                  <input name="token_budget" defaultValue={t.token_budget ?? ""} size={8} /> policy{" "}
                  <select name="policy" defaultValue={t.policy}>
                    <option>cheapest</option>
                    <option>fastest</option>
                    <option>quality</option>
                  </select>
                  <br />
                  blocked topics <input name="blocked_topics" defaultValue={(t.blocked_topics ?? []).join(", ")} size={30} />{" "}
                  routes <input name="routes" defaultValue={JSON.stringify(t.routes ?? {})} size={24} />
                  <br />
                  cache <input type="checkbox" name="cache_enabled" defaultChecked={t.cache_enabled} /> threshold{" "}
                  <input name="cache_threshold" defaultValue={t.cache_threshold} size={4} /> TTL sec{" "}
                  <input name="cache_ttl_sec" defaultValue={t.cache_ttl_sec} size={6} /> <button>Save</button>
                </form>
              </td>
              <td>
                {keys
                  .filter((k: any) => k.team_id === t.id)
                  .map((k: any) => (
                    <div key={k.key_prefix}>
                      <code>{k.key_prefix}…</code>
                    </div>
                  ))}
                <form action={newKeyAction}>
                  <input type="hidden" name="id" value={t.id} />
                  <button>New key</button>
                </form>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
