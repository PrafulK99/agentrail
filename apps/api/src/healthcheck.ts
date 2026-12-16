// Compose starts Web only when the API can also reach PostgreSQL.
const port = process.env.PORT ?? '3001';
const response = await fetch(`http://127.0.0.1:${port}/ready`, {
  signal: AbortSignal.timeout(4_000),
});
process.exitCode = response.ok ? 0 : 1;
