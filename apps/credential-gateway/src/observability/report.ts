import { telemetryForProcess } from '@agentrail/telemetry';

/**
 * Reports a failure that is ours to fix, with the execution whose call it
 * was, when it was one's. Every time: Sentry groups repeats.
 *
 * `level` is `warning` for what is a signal rather than a fault -- a rate
 * limit that outlasted the gateway's wait means capacity is short -- and
 * `group` names what Sentry groups the report under, where the message alone
 * would split one cause into many issues or join several into one.
 */
export function reportFailure(
  error: unknown,
  executionId: string | undefined,
  options: {
    readonly level?: 'warning';
    readonly group?: readonly string[];
    readonly tags?: Readonly<Record<string, string>>;
  } = {},
): void {
  telemetryForProcess().report(
    error,
    {},
    {
      tags: {
        ...options.tags,
        ...(executionId === undefined ? {} : { execution_id: executionId }),
      },
    },
    options.level,
    options.group,
  );
}
