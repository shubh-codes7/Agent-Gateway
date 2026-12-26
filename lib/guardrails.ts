import Ajv from "ajv";

// ---------- PII redaction ----------
// Order matters: Aadhaar (12 digits) before phone (10 digits) so it is not half-matched.
const PII: [string, RegExp][] = [
  ["EMAIL", /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g],
  ["AADHAAR", /(?<!\d)[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}(?!\d)/g],
  ["PAN", /\b[A-Z]{5}[0-9]{4}[A-Z]\b/gi],
  ["PHONE", /(?<!\d)(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g],
];

export function redact(text: string): string {
  let out = text;
  for (const [label, re] of PII) out = out.replace(re, `[REDACTED_${label}]`);
  return out;
}

/** Redact every text part of every message (string content or [{type:"text", text}] parts). */
export function redactMessages(messages: any[]): any[] {
  return messages.map((m) => {
    if (typeof m.content === "string") return { ...m, content: redact(m.content) };
    if (Array.isArray(m.content)) {
      return {
        ...m,
        content: m.content.map((p: any) => (p?.type === "text" ? { ...p, text: redact(p.text ?? "") } : p)),
      };
    }
    return m;
  });
}

export function messageText(m: any): string {
  if (typeof m?.content === "string") return m.content;
  if (Array.isArray(m?.content)) return m.content.map((p: any) => p?.text ?? "").join(" ");
  return "";
}

// ---------- Blocked topics ----------
/** Returns the first blocked topic found in the user's messages, or null. */
export function findBlockedTopic(messages: any[], topics: string[]): string | null {
  if (!topics?.length) return null;
  const userText = messages
    .filter((m) => m.role === "user")
    .map(messageText)
    .join(" ")
    .toLowerCase();
  for (const t of topics) {
    const topic = t.trim().toLowerCase();
    if (topic && userText.includes(topic)) return t;
  }
  return null;
}

// ---------- JSON schema validation ----------
const ajv = new Ajv({ allErrors: true, strict: false });

export function validateJson(text: string, schema: object): { ok: true } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(stripFences(text));
  } catch (e: any) {
    return { ok: false, error: "Output is not valid JSON: " + e.message };
  }
  const validate = ajv.compile(schema);
  if (validate(data)) return { ok: true };
  return { ok: false, error: ajv.errorsText(validate.errors) };
}

export function stripFences(text: string) {
  return text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```$/, "").trim();
}
