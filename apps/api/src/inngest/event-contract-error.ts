import { NonRetriableError } from 'inngest';

/**
 * A job's event did not match the schema its job reads. The same event fails
 * the same way on every attempt, so Inngest stops at the first one; the Zod
 * error, which names the field and the rule but never the value, is the cause.
 */
export class EventContractError extends NonRetriableError {
  override readonly name = 'EventContractError';
}

/**
 * The data a `step.invoke` caller passed, without the `_inngest` key Inngest
 * adds to an invoked run's `event.data` (who invoked it, and the invoke's
 * correlation). The SDK leaves that key in place, so a strict schema of the
 * caller's own fields reads this instead of `event.data`.
 */
export function invokedData(
  data: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(data).filter(([key]) => key !== '_inngest'),
  );
}
