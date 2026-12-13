import {
  authSyncOperationResponseSchema,
  type AuthSyncOperationResponse,
} from '@agentrail/contracts';
import { z } from 'zod';
import type { Api } from '../client';
import { apiCopy } from '../../copy/api';
import { ApiError } from '../errors';
import type { ApiRequest } from '../client';
const journalSchema = z.object({
  key: z.string(),
  operationId: z.string().optional(),
});
async function journalKey(userId: string, path: string, options: ApiRequest) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([userId, path, options.method, options.body]),
  );
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return (
    'argus-command:' +
    Array.from(new Uint8Array(digest), (value) =>
      value.toString(16).padStart(2, '0'),
    ).join('')
  );
}
export type CommandPolling = 'bounded' | 'until-terminal';

function pause(signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort);
      resolve();
    }, 1500);
    signal.addEventListener('abort', abort, { once: true });
  });
}
async function poll(
  api: Api,
  operation: AuthSyncOperationResponse,
  signal: AbortSignal,
  onStatus: (value: AuthSyncOperationResponse) => void,
  polling: CommandPolling,
) {
  let current = operation;
  for (
    let attempt = 0;
    (polling === 'until-terminal' || attempt < 4) &&
    current.status !== 'succeeded' &&
    current.status !== 'failed';
    attempt++
  ) {
    onStatus(current);
    await pause(signal);
    current = await api(
      `/v1/auth-sync-operations/${current.operationId}`,
      authSyncOperationResponseSchema,
      { signal },
    );
  }
  return current;
}
export async function executeCommand<T>(
  api: Api,
  userId: string,
  path: string,
  schema: z.ZodType<T>,
  options: ApiRequest,
  signal: AbortSignal,
  onStatus: (value: AuthSyncOperationResponse) => void,
  polling: CommandPolling = 'bounded',
): Promise<{ data: T | null } | undefined> {
  const storageKey = await journalKey(userId, path, options);
  const stored = journalSchema.safeParse(
    JSON.parse(sessionStorage.getItem(storageKey) ?? 'null'),
  );
  const journal = stored.success ? stored.data : { key: crypto.randomUUID() };
  sessionStorage.setItem(storageKey, JSON.stringify(journal));
  const send = () =>
    api(path, z.unknown(), { ...options, idempotencyKey: journal.key, signal });
  let raw: unknown = journal.operationId
    ? await api(
        `/v1/auth-sync-operations/${journal.operationId}`,
        authSyncOperationResponseSchema,
        { signal },
      )
    : await send();
  const parsed = authSyncOperationResponseSchema.safeParse(raw);
  if (parsed.success) {
    journal.operationId = parsed.data.operationId;
    sessionStorage.setItem(storageKey, JSON.stringify(journal));
    const operation = await poll(api, parsed.data, signal, onStatus, polling);
    if (operation.status === 'failed') {
      sessionStorage.removeItem(storageKey);
      throw new ApiError(
        409,
        operation.errorCode ?? 'OPERATION_FAILED',
        apiCopy.operationFailed,
      );
    }
    if (operation.status !== 'succeeded') {
      onStatus(operation);
      return;
    }
    // The same idempotency key recovers a completed result, not a new operation.
    raw = await send();
  }
  const response = schema.safeParse(raw);
  const terminal = authSyncOperationResponseSchema.safeParse(raw);
  if (
    !response.success &&
    !(terminal.success && terminal.data.status === 'succeeded')
  )
    throw new ApiError(0, 'UNCONFIRMED_RESPONSE', apiCopy.unconfirmed);
  sessionStorage.removeItem(storageKey);
  return { data: response.success ? response.data : null };
}
