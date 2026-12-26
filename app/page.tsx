import { connection } from "next/server";
import { enabledProviders } from "@/lib/providers";

export default async function Home() {
  await connection();
  return (
    <>
      <h1>Tomato AI Platform</h1>
      <p>One OpenAI-compatible gateway for every Tomato team: routing, fallbacks, semantic cache, guardrails, budgets,
        a prompt registry, evals and tracing.</p>
      <div className="card">
        <p>Providers enabled: <b>{enabledProviders().join(", ")}</b></p>
        <pre>{`curl ${"<this-host>"}/v1/chat/completions \\
  -H "Authorization: Bearer <team api key>" \\
  -H "Content-Type: application/json" \\
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Hello"}], "stream": true}'`}</pre>
        <p className="muted">Admin pages use basic auth (see README for test logins).</p>
      </div>
    </>
  );
}
