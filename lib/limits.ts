// Per-key requests-per-minute limiter, in memory (sliding 60s window of timestamps).
const DEFAULT_RPM = Number(process.env.DEFAULT_RPM || 600);

const g = globalThis as unknown as { __rpm?: Map<string, number[]> };
const windows = (g.__rpm ??= new Map());

/** Returns null if allowed, or the seconds to wait if the key is over its limit. */
export function checkRpm(keyHash: string, rpm: number | null): number | null {
  const limit = rpm ?? DEFAULT_RPM;
  const now = Date.now();
  const list = (windows.get(keyHash) ?? []).filter((t: number) => now - t < 60_000);
  if (list.length >= limit) {
    windows.set(keyHash, list);
    return Math.max(1, Math.ceil((60_000 - (now - list[0])) / 1000));
  }
  list.push(now);
  windows.set(keyHash, list);
  return null;
}
