// Circuit breaker per provider, kept in memory (single gateway process).
//   closed    -> requests go through; count consecutive failures
//   open      -> after FAILURE_LIMIT failures in a row; skip provider for OPEN_MS
//   half-open -> after OPEN_MS, let ONE trial request through
//                success -> closed, failure -> open again

const FAILURE_LIMIT = Number(process.env.BREAKER_FAILURES || 3);
const OPEN_MS = Number(process.env.BREAKER_OPEN_MS || 30_000);

type State = { failures: number; openedAt: number | null; trialInFlight: boolean };

const g = globalThis as unknown as { __breakers?: Map<string, State> };
const breakers = (g.__breakers ??= new Map());

function get(provider: string): State {
  let s = breakers.get(provider);
  if (!s) {
    s = { failures: 0, openedAt: null, trialInFlight: false };
    breakers.set(provider, s);
  }
  return s;
}

export function breakerState(provider: string): "closed" | "open" | "half-open" {
  const s = get(provider);
  if (s.openedAt === null) return "closed";
  return Date.now() - s.openedAt >= OPEN_MS ? "half-open" : "open";
}

/** Returns true if we are allowed to call this provider right now. */
export function canCall(provider: string): boolean {
  const state = breakerState(provider);
  if (state === "closed") return true;
  if (state === "open") return false;
  const s = get(provider);
  if (s.trialInFlight) return false; // only one trial request in half-open
  s.trialInFlight = true;
  return true;
}

export function recordSuccess(provider: string) {
  const s = get(provider);
  s.failures = 0;
  s.openedAt = null;
  s.trialInFlight = false;
}

export function recordFailure(provider: string) {
  const s = get(provider);
  s.trialInFlight = false;
  s.failures++;
  if (s.openedAt !== null || s.failures >= FAILURE_LIMIT) s.openedAt = Date.now();
}

export function allBreakers() {
  return [...breakers.entries()].map(([provider, s]) => ({
    provider,
    state: breakerState(provider),
    failures: s.failures,
  }));
}
