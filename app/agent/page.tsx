"use client";
import { useState } from "react";

type Msg = { role: string; content: string | null; tool_calls?: any[]; tool_call_id?: string };

export default function AgentPage() {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [steps, setSteps] = useState<any[]>([]);
  const [input, setInput] = useState("Hi, I want a refund for order ORD-1001, the earbuds stopped working.");
  const [customer, setCustomer] = useState("Asha");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function send() {
    if (!input.trim()) return;
    setBusy(true);
    setError("");
    const next = [...messages, { role: "user", content: input }];
    setInput("");
    try {
      const res = await fetch("/api/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next, customer_name: customer }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "agent failed");
      setMessages(data.messages);
      setSteps(data.steps);
    } catch (e: any) {
      setError(e.message);
      setMessages(next);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1>Refund agent (runs through the gateway)</h1>
      <p className="muted">
        Mock orders: ORD-1001 (₹1499, delivered 2 days ago), ORD-1002 (₹4999, needs a human), ORD-1003 (outside the window),
        ORD-1004 (in transit), ORD-1005 (cancelled), ORD-1006 (₹1799). Every LLM call goes through /v1/chat/completions as
        team <b>refund-agent</b>; see its traces on the <a href="/dashboard">dashboard</a>.
      </p>
      <div className="card">
        {messages
          .filter((m) => (m.role === "user" || m.role === "assistant") && m.content)
          .map((m, i) => (
            <p key={i}>
              <b>{m.role === "user" ? customer : "Agent"}:</b> {m.content}
            </p>
          ))}
        {busy && <p className="muted">Agent is thinking…</p>}
        {error && <p className="bad">{error}</p>}
        <div style={{ display: "flex", gap: 8 }}>
          <input value={customer} onChange={(e) => setCustomer(e.target.value)} size={10} />
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && send()}
            style={{ flex: 1 }}
          />
          <button onClick={send} disabled={busy}>Send</button>
          <button onClick={() => { setMessages([]); setSteps([]); }} disabled={busy}>Reset</button>
        </div>
      </div>
      {steps.length > 0 && (
        <div className="card">
          <h3>Tool calls in the last turn</h3>
          {steps.map((s, i) => (
            <pre key={i}>{s.tool}({JSON.stringify(s.args)}) → {JSON.stringify(s.result)}</pre>
          ))}
        </div>
      )}
    </>
  );
}
