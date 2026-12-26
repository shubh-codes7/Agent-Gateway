// Runs once when the Next.js server starts.
// Default: run the background worker inside the web process (simplest hosting: one service).
// Set RUN_WORKER=separate to run it as its own process with `npm run worker` instead.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.RUN_WORKER === "separate") return;
  const { startWorker } = await import("./lib/worker");
  startWorker();
}
