// Small unit tests for the pure pieces: circuit breaker, PII redaction, schema check, prompt variables.
//   npm test
import assert from "node:assert/strict";

process.env.BREAKER_FAILURES = "3";
process.env.BREAKER_OPEN_MS = "100";

async function main() {
  const b = await import("../lib/breaker");
  const { redact, findBlockedTopic, validateJson } = await import("../lib/guardrails");
  const { fill } = await import("../lib/prompts");

  // breaker: closed -> open after 3 failures -> half-open after 100ms -> one trial -> closed on success
  assert.equal(b.canCall("p"), true);
  b.recordFailure("p"); b.recordFailure("p");
  assert.equal(b.breakerState("p"), "closed");
  b.recordFailure("p");
  assert.equal(b.breakerState("p"), "open");
  assert.equal(b.canCall("p"), false);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(b.breakerState("p"), "half-open");
  assert.equal(b.canCall("p"), true, "one trial allowed");
  assert.equal(b.canCall("p"), false, "second trial blocked");
  b.recordFailure("p");
  assert.equal(b.breakerState("p"), "open", "failed trial re-opens");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(b.canCall("p"), true);
  b.recordSuccess("p");
  assert.equal(b.breakerState("p"), "closed");

  // PII
  const red = redact("Call +91 98765 43210 or 9876543210, mail a.b@x.in, Aadhaar 2345 6789 0123, PAN ABCDE1234F");
  assert.ok(!/\d{5}/.test(red.replace(/REDACTED_\w+/g, "")), red);
  for (const label of ["PHONE", "EMAIL", "AADHAAR", "PAN"]) assert.ok(red.includes(`[REDACTED_${label}]`), label);
  assert.equal(redact("Order ORD-1001 costs 1499"), "Order ORD-1001 costs 1499");

  // blocked topics
  assert.equal(findBlockedTopic([{ role: "user", content: "tell me about Crypto" }], ["crypto"]), "crypto");
  assert.equal(findBlockedTopic([{ role: "system", content: "crypto" }], ["crypto"]), null);

  // schema
  const schema = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] };
  assert.equal(validateJson('{"ok": true}', schema).ok, true);
  assert.equal(validateJson('```json\n{"ok": true}\n```', schema).ok, true);
  assert.equal(validateJson('{"ok": "yes"}', schema).ok, false);
  assert.equal(validateJson("not json", schema).ok, false);

  // prompt variables
  assert.equal(fill("Hi {{name}}, window {{ days }}", { name: "Asha", days: 7 }), "Hi Asha, window 7");

  console.log("unit tests passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

export {};
