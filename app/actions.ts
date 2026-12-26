"use server";
// Server actions used by the admin pages' forms.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getDb, q } from "@/lib/db";
import { createTeam, hashKey, newApiKey } from "@/lib/schema";
import { addVersion, promote } from "@/lib/prompts";

const num = (v: FormDataEntryValue | null) => (v === null || v === "" ? null : Number(v));
const list = (v: FormDataEntryValue | null) =>
  String(v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

// New keys are shown once via a 30-second cookie (never in the URL, so they don't land in logs).
async function showKeyOnce(key: string) {
  (await cookies()).set("new_key", key, { maxAge: 30, httpOnly: true, path: "/admin", sameSite: "strict" });
  redirect("/admin");
}

export async function createTeamAction(form: FormData) {
  const { api_key } = await createTeam(await getDb(), {
    name: String(form.get("name") || "team"),
    rpm: num(form.get("rpm")),
    budget_inr: num(form.get("budget_inr")),
    blocked_topics: list(form.get("blocked_topics")),
    policy: String(form.get("policy") || "cheapest"),
  });
  await showKeyOnce(api_key);
}

export async function updateTeamAction(form: FormData) {
  let routes = {};
  try {
    routes = JSON.parse(String(form.get("routes") || "{}"));
  } catch {}
  await q(
    `UPDATE teams SET rpm=$2, budget_inr=$3, token_budget=$4, policy=$5, blocked_topics=$6, routes=$7,
            cache_enabled=$8, cache_threshold=$9, cache_ttl_sec=$10 WHERE id=$1`,
    [
      Number(form.get("id")),
      num(form.get("rpm")),
      num(form.get("budget_inr")),
      num(form.get("token_budget")),
      String(form.get("policy")),
      list(form.get("blocked_topics")),
      JSON.stringify(routes),
      form.get("cache_enabled") === "on",
      Number(form.get("cache_threshold") || 0.92),
      Number(form.get("cache_ttl_sec") || 3600),
    ],
  );
  revalidatePath("/admin");
}

export async function resetSpendAction(form: FormData) {
  await q(`UPDATE teams SET spent_inr=0, tokens_used=0 WHERE id=$1`, [Number(form.get("id"))]);
  revalidatePath("/admin");
}

export async function newKeyAction(form: FormData) {
  const key = newApiKey();
  await q(`INSERT INTO api_keys (key_hash, key_prefix, team_id) VALUES ($1,$2,$3)`, [
    hashKey(key),
    key.slice(0, 10),
    Number(form.get("id")),
  ]);
  await showKeyOnce(key);
}

export async function addPromptVersionAction(form: FormData) {
  await addVersion(String(form.get("name")), String(form.get("template")));
  revalidatePath("/prompts");
}

export async function promoteAction(form: FormData) {
  await promote(String(form.get("name")), Number(form.get("version")));
  revalidatePath("/prompts");
}

export async function startEvalAction(form: FormData) {
  const models = list(form.get("models"));
  const versions = list(form.get("versions")).map(Number);
  await q(`INSERT INTO eval_runs (prompt_name, dataset_name, versions, models) VALUES ($1,$2,$3,$4)`, [
    String(form.get("prompt")),
    String(form.get("dataset")),
    JSON.stringify(versions),
    JSON.stringify(models),
  ]);
  revalidatePath("/prompts");
}
