import {
  bootstrapRoles,
  readBootstrapEnvironment,
} from '../bootstrap-roles.js';

// Entry point for the one-off bootstrap task. It reads only the environment
// the task definition supplies, prints the effective policy, and exits
// non-zero on any verification failure. No secret value is ever logged.
async function main(): Promise<void> {
  await bootstrapRoles(readBootstrapEnvironment(process.env));
  console.log('Database role bootstrap complete');
}

main().catch((error: unknown) => {
  console.error(
    'Database role bootstrap failed',
    error instanceof Error ? error.message : error,
  );
  process.exitCode = 1;
});
