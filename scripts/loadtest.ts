// G2 load test: N concurrent streaming requests against the mock provider (so provider time is fixed),
// then report the gateway's own overhead from the X-Tomato-Overhead-Ms header.
//   BASE_URL=http://localhost:3000 CONCURRENCY=50 ROUNDS=4 npm run loadtest
// The server needs ENABLE_MOCK_PROVIDER=1 and EVAL_HOOKS=1.
const BASE = process.env.BASE_URL || "http://localhost:3000";
const CONCURRENCY = Number(process.env.CONCURRENCY || 50);
const ROUNDS = Number(process.env.ROUNDS || 4);

function pct(arr: number[], p: number) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

async function one(key: string, i: number) {
  const start = Date.now();
  const r = await fetch(`${BASE}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}`, "X-Tomato-Cache": "skip" },
    body: JSON.stringify({ model: "mock-1", stream: true, messages: [{ role: "user", content: `load test ${i}` }] }),
  });
  const ttfb = Date.now() - start;
  await r.text();
  return { ok: r.ok, overhead: Number(r.headers.get("x-tomato-overhead-ms") || 0), ttfb, total: Date.now() - start };
}

async function main() {
  const key = (await (await fetch(`${BASE}/api/eval/team`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rpm: 100000 }) })).json()).api_key;
  // warm up
  await one(key, -1);
  const results: Awaited<ReturnType<typeof one>>[] = [];
  const t0 = Date.now();
  for (let round = 0; round < ROUNDS; round++) {
    results.push(...(await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => one(key, round * CONCURRENCY + i)))));
  }
  const secs = (Date.now() - t0) / 1000;
  const ok = results.filter((r) => r.ok);
  const over = ok.map((r) => r.overhead);
  console.log(`requests: ${results.length} (${CONCURRENCY} concurrent streams x ${ROUNDS} rounds), ok: ${ok.length}, ${(results.length / secs).toFixed(1)} req/s`);
  console.log(`gateway overhead (provider time excluded): p50 ${pct(over, 50)} ms, p95 ${pct(over, 95)} ms, max ${Math.max(...over)} ms`);
  console.log(`end-to-end total (incl. mock provider): p50 ${pct(ok.map((r) => r.total), 50)} ms, p95 ${pct(ok.map((r) => r.total), 95)} ms`);
}

main();

export {};
