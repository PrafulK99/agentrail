import { fileURLToPath } from 'node:url';

import { z } from 'zod';

import { ApplicationError, ConfigurationError } from '../errors/index.js';
import { createInngestClient } from '../inngest/client.js';
import { createNotificationPublisher } from '../inngest/publishers/notification-publisher.js';
import { SupportCommandError } from '../modules/auth-sync-operations/support-context.js';
import { createNotificationService } from '../modules/notifications/service.js';
import { createLogger } from '../observability/logger.js';
import { loadConfig } from '../plugins/config.js';

/**
 * `pnpm --filter @agentrail/api support:notification-check --to <address>`
 *
 * Asks for one `notification_check` email to the address, through the whole
 * path: the Inngest event, the notification function, and the Customer.io
 * adapter. It prints once the email is requested; whether it was delivered is
 * in the Inngest run and in the workspace's delivery log in Customer.io.
 */

type Environment = Record<string, string | undefined>;

function addressOf(argv: readonly string[]): string {
  const [flag, value, ...rest] = argv;
  const address = z.email().safeParse(value);
  if (flag !== '--to' || rest.length > 0 || !address.success) {
    throw new SupportCommandError(
      'SUPPORT_COMMAND_INVALID',
      'This command needs --to and an email address, and nothing else.',
    );
  }
  return address.data;
}

async function run(
  environment: Environment,
  argv: readonly string[],
): Promise<void> {
  const to = addressOf(argv);
  const config = loadConfig(environment);
  const inngest = createInngestClient(config, createLogger(config));
  const notifications = createNotificationService({
    publisher: createNotificationPublisher(inngest),
  });
  await notifications.send({ type: 'notification_check', to, data: {} });
  process.stdout.write(
    `${JSON.stringify({ kind: 'requested', type: 'notification_check' })}\n`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    await run(process.env, process.argv.slice(2));
  } catch (error) {
    // A refusal or a configuration failure says what to change; any other
    // failure's text stays out of the output, as the API's does.
    process.stderr.write(
      `${JSON.stringify({
        type: error instanceof Error ? error.name : 'Error',
        ...(error instanceof ApplicationError ||
        error instanceof ConfigurationError
          ? { message: error.message }
          : {}),
      })}\n`,
    );
    process.exitCode = 1;
  }
}
