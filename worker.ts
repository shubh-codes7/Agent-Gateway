// Standalone worker process: `npm run worker` (needs DATABASE_URL pointing at real Postgres,
// because the embedded PGlite database can only be opened by one process).
import { startWorker } from "./lib/worker";

if (!process.env.DATABASE_URL) {
  console.error("Set DATABASE_URL to run the worker as a separate process.");
  process.exit(1);
}
startWorker();
