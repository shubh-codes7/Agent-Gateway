// Background worker. Two loops:
//  1. trace loop: move rows from trace_queue -> traces (batch of 200 every second)
//  2. eval loop:  pick a queued eval run, run every (prompt version x model x dataset item)
//                 through the gateway, store accuracy / latency / cost per combination.
// Runs inside the web process by default (RUN_WORKER=inline) or as its own process (npm run worker).
import { q, q1 } from "./db";
import { handleChatCompletion } from "./gateway";
import { MODELS, costInr } from "./providers";

const COLS = [
  "request_id", "team_id", "created_at", "route", "policy", "model_requested", "provider", "model", "status",
  "error", "prompt_tokens", "completion_tokens", "cost_inr", "latency_ms", "overhead_ms", "cache_hit", "fallback",
  "attempts", "stream", "prompt_name", "prompt_version", "input_preview", "output_preview",
];

export async function drainTraces(): Promise<number> {
  const rows = await q<{ payload: any }>(
    `DELETE FROM trace_queue WHERE id IN (
       SELECT id FROM trace_queue ORDER BY id LIMIT 200 FOR UPDATE SKIP LOCKED
     ) RETURNING payload`,
  );
  for (const { payload } of rows) {
    const p = typeof payload === "string" ? JSON.parse(payload) : payload;
    const values = COLS.map((c) => (c === "attempts" ? JSON.stringify(p.attempts ?? null) : p[c] ?? null));
    await q(
      `INSERT INTO traces (${COLS.join(",")}) VALUES (${COLS.map((_, i) => `$${i + 1}`).join(",")})`,
      values,
    ).catch((e) => console.error("trace insert failed", e.message));
  }
  return rows.length;
}

export async function runOneEval(): Promise<boolean> {
  const run = await q1<any>(
    `UPDATE eval_runs SET status = 'running' WHERE id = (
       SELECT id FROM eval_runs WHERE status = 'queued' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED
     ) RETURNING *`,
  );
  if (!run) return false;
  try {
    const ds = await q1<any>(`SELECT items FROM eval_datasets WHERE name = $1`, [run.dataset_name]);
    if (!ds) throw new Error(`dataset ${run.dataset_name} not found`);
    const items: any[] = typeof ds.items === "string" ? JSON.parse(ds.items) : ds.items;
    const versions: number[] = typeof run.versions === "string" ? JSON.parse(run.versions) : run.versions;
    const models: string[] = typeof run.models === "string" ? JSON.parse(run.models) : run.models;
    const key = (await q1<any>(`SELECT value FROM settings WHERE key = 'eval_api_key'`))!.value;

    const results = [];
    for (const version of versions) {
      for (const modelId of models) {
        let correct = 0, errors = 0, totalMs = 0, cost = 0;
        const samples: any[] = [];
        for (const item of items) {
          const start = Date.now();
          const res = await handleChatCompletion(
            {
              model: modelId,
              temperature: 0,
              tomato_prompt: { name: run.prompt_name, version, variables: item.variables ?? {} },
              messages: [{ role: "user", content: item.input }],
            },
            new Headers({ authorization: `Bearer ${key}`, "x-tomato-cache": "skip", "x-tomato-route": "eval" }),
          );
          totalMs += Date.now() - start;
          if (!res.ok) {
            errors++;
            samples.push({ input: item.input, error: (await res.text()).slice(0, 200) });
            continue;
          }
          const data = await res.json();
          const answer: string = data.choices?.[0]?.message?.content ?? "";
          const ok = answer.toLowerCase().includes(String(item.expected).toLowerCase());
          if (ok) correct++;
          const used = MODELS.find((m) => m.id === data.model) ?? MODELS.find((m) => m.id === modelId);
          if (used) cost += costInr(used, data.usage?.prompt_tokens ?? 0, data.usage?.completion_tokens ?? 0);
          samples.push({ input: item.input, expected: item.expected, answer: answer.slice(0, 200), correct: ok });
        }
        results.push({
          version,
          model: modelId,
          n: items.length,
          accuracy: items.length ? correct / items.length : 0,
          errors,
          avg_latency_ms: Math.round(totalMs / Math.max(1, items.length)),
          cost_inr: Number(cost.toFixed(6)),
          samples,
        });
      }
    }
    await q(`UPDATE eval_runs SET status = 'done', results = $2, finished_at = now() WHERE id = $1`, [
      run.id,
      JSON.stringify(results),
    ]);
  } catch (e: any) {
    await q(`UPDATE eval_runs SET status = 'failed', error = $2, finished_at = now() WHERE id = $1`, [run.id, e.message]);
  }
  return true;
}

const g = globalThis as unknown as { __workerStarted?: boolean };

export function startWorker() {
  if (g.__workerStarted) return;
  g.__workerStarted = true;
  console.log("[worker] started: trace loop + eval loop");

  const traceLoop = async () => {
    try {
      await drainTraces();
    } catch (e: any) {
      console.error("[worker] trace loop", e.message);
    }
    setTimeout(traceLoop, 1000);
  };
  const evalLoop = async () => {
    try {
      while (await runOneEval()) {}
    } catch (e: any) {
      console.error("[worker] eval loop", e.message);
    }
    setTimeout(evalLoop, 3000);
  };
  traceLoop();
  evalLoop();
}
