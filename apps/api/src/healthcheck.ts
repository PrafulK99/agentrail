/**
 * The ingest worker's container health check (`node dist/healthcheck.js`): its own `/health`, which reflects only its process
 * and its flush loop, never `/ready`, so an outage of ClickHouse or
 * PostgreSQL never has ECS replace every task. Exits 0 when the process
 * answers healthy, and non-zero otherwise, a failed request included.
 */
const port = process.env.PORT ?? '3001';
const response = await fetch(`http://127.0.0.1:${port}/health`, {
  signal: AbortSignal.timeout(4_000),
});
process.exitCode = response.ok ? 0 : 1;
