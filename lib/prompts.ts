// Prompt registry: versioned templates with {{variables}}. The "active" version is a DB pointer,
// so promoting a version is one UPDATE, with no deploy.
import { q, q1 } from "./db";

export function fill(template: string, vars: Record<string, unknown>) {
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars[k] !== undefined ? String(vars[k]) : `{{${k}}}`));
}

export async function renderPrompt(name: string, vars: Record<string, unknown>, version?: number) {
  const row = await q1<{ name: string; version: number; template: string }>(
    version
      ? `SELECT name, version, template FROM prompt_versions WHERE name = $1 AND version = $2`
      : `SELECT v.name, v.version, v.template FROM prompts p
           JOIN prompt_versions v ON v.name = p.name AND v.version = p.active_version
          WHERE p.name = $1`,
    version ? [name, version] : [name],
  );
  if (!row) return null;
  return { name: row.name, version: row.version, text: fill(row.template, vars) };
}

export async function listPrompts() {
  return q(
    `SELECT v.name, v.version, v.template, v.created_at, (p.active_version = v.version) AS active
       FROM prompt_versions v JOIN prompts p ON p.name = v.name
      ORDER BY v.name, v.version`,
  );
}

export async function addVersion(name: string, template: string) {
  const next = await q1<{ v: number }>(`SELECT COALESCE(MAX(version), 0) + 1 AS v FROM prompt_versions WHERE name = $1`, [name]);
  const version = Number(next!.v);
  await q(`INSERT INTO prompt_versions (name, version, template) VALUES ($1, $2, $3)`, [name, version, template]);
  await q(`INSERT INTO prompts (name, active_version) VALUES ($1, $2) ON CONFLICT (name) DO NOTHING`, [name, version]);
  return version;
}

export async function promote(name: string, version: number) {
  const exists = await q1(`SELECT 1 FROM prompt_versions WHERE name = $1 AND version = $2`, [name, version]);
  if (!exists) return false;
  await q(`UPDATE prompts SET active_version = $2 WHERE name = $1`, [name, version]);
  return true;
}
