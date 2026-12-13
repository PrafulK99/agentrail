import { establishAuthEventCheckpointBaseline } from '../auth-event-checkpoint-baseline.js';
import { createMigrationDatabase } from '../migration-runtime.js';

function parseBaseline(value: string): Date {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/.exec(
      value,
    );
  if (!match) {
    throw new Error('baseline must be an RFC3339 UTC instant');
  }
  const parsed = new Date(value);
  const [, year, month, day, hour, minute, second] = match;
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.getUTCFullYear() !== Number(year) ||
    parsed.getUTCMonth() + 1 !== Number(month) ||
    parsed.getUTCDate() !== Number(day) ||
    parsed.getUTCHours() !== Number(hour) ||
    parsed.getUTCMinutes() !== Number(minute) ||
    parsed.getUTCSeconds() !== Number(second) ||
    parsed > new Date()
  ) {
    throw new Error('baseline must be a past RFC3339 UTC instant');
  }
  return parsed;
}

async function main(): Promise<void> {
  const [flag, value] = process.argv.slice(2);
  if (
    flag !== '--baseline-at' ||
    value === undefined ||
    process.argv.length !== 4
  ) {
    throw new Error(
      'Usage: auth-event-checkpoint-baseline --baseline-at <RFC3339 UTC>',
    );
  }
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const database = createMigrationDatabase(connectionString, () => undefined);
  try {
    const result = await establishAuthEventCheckpointBaseline(
      database.db,
      parseBaseline(value),
    );
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    await database.close();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(
    `Auth-event checkpoint baseline failed: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exitCode = 1;
});
