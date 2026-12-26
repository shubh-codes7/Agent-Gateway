import { connection } from "next/server";
import { q } from "@/lib/db";
import { listPrompts } from "@/lib/prompts";
import { MODELS, providerEnabled } from "@/lib/providers";
import { addPromptVersionAction, promoteAction, startEvalAction } from "../actions";

export default async function Prompts() {
  await connection();
  const prompts = await listPrompts();
  const runs = await q(`SELECT * FROM eval_runs ORDER BY id DESC LIMIT 10`);
  const datasets = await q(`SELECT name, jsonb_array_length(items) AS n FROM eval_datasets ORDER BY name`);
  const names = [...new Set(prompts.map((p: any) => p.name))];
  const models = MODELS.filter((m) => providerEnabled(m.provider) && m.provider !== "mock").map((m) => m.id);
  const defaultModels = (models.length ? [models[0], models.at(-1)] : ["mock-1"]).join(", ");

  return (
    <>
      <h1>Prompt registry</h1>
      <table>
        <thead>
          <tr><th>Prompt</th><th>Version</th><th>Template</th><th>Live?</th></tr>
        </thead>
        <tbody>
          {prompts.map((p: any) => (
            <tr key={`${p.name}-${p.version}`}>
              <td>{p.name}</td>
              <td>v{p.version}</td>
              <td><pre>{p.template}</pre></td>
              <td>
                {p.active ? (
                  <b className="ok">live</b>
                ) : (
                  <form action={promoteAction}>
                    <input type="hidden" name="name" value={p.name} />
                    <input type="hidden" name="version" value={p.version} />
                    <button>Promote</button>
                  </form>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="card">
        <h3>Add a version</h3>
        <form action={addPromptVersionAction}>
          <input name="name" placeholder="prompt name" list="prompt-names" required />
          <datalist id="prompt-names">{names.map((n) => <option key={n} value={n} />)}</datalist>
          <textarea name="template" rows={4} placeholder="Template with {{variables}}" required />
          <button>Save new version</button>
        </form>
      </div>

      <h1>Evals</h1>
      <div className="card">
        <form action={startEvalAction}>
          prompt <select name="prompt">{names.map((n) => <option key={n}>{n}</option>)}</select>{" "}
          dataset <select name="dataset">{datasets.map((d: any) => <option key={d.name}>{d.name}</option>)}</select>{" "}
          versions <input name="versions" defaultValue="1, 2" size={6} />{" "}
          models <input name="models" defaultValue={defaultModels} size={45} />{" "}
          <button>Run eval (background)</button>
        </form>
        <p className="muted">Available models: {models.join(", ") || "mock-1"}. Datasets: {datasets.map((d: any) => `${d.name} (${d.n} items)`).join(", ")}</p>
      </div>

      {runs.map((r: any) => (
        <div className="card" key={r.id}>
          <b>Run #{r.id}</b> {r.prompt_name} on {r.dataset_name} – <b>{r.status}</b>
          {r.error && <span className="bad"> {r.error}</span>}
          {r.results && (
            <table style={{ marginTop: 8 }}>
              <thead>
                <tr><th>Version</th><th>Model</th><th>Accuracy</th><th>Avg latency</th><th>Cost</th><th>Errors</th></tr>
              </thead>
              <tbody>
                {r.results.map((x: any) => (
                  <tr key={`${x.version}-${x.model}`}>
                    <td>v{x.version}</td>
                    <td>{x.model}</td>
                    <td>{Math.round(x.accuracy * 100)}% ({Math.round(x.accuracy * x.n)}/{x.n})</td>
                    <td>{x.avg_latency_ms} ms</td>
                    <td>₹{x.cost_inr}</td>
                    <td>{x.errors}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </>
  );
}
