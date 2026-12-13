'use client';
import { useEffect, useRef, useState } from 'react';
import { useSession } from '@agentrail/web-auth';
import type { AuthSyncOperationResponse } from '@agentrail/contracts';
import type { z } from 'zod';
import { useApi } from '../../lib/auth/use-api';
import { apiCopy } from '../../copy/api';
import { ApiError } from '../errors';
import type { ApiRequest } from '../client';
import { executeCommand, type CommandPolling } from './execute-command';
export function useCommand(polling: CommandPolling = 'bounded') {
  const api = useApi();
  const { user } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [operation, setOperation] = useState<AuthSyncOperationResponse>();
  const [uncertain, setUncertain] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function execute<T>(
    path: string,
    schema: z.ZodType<T>,
    options: ApiRequest,
  ) {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError(undefined);
    try {
      if (!user) throw new ApiError(401, 'SESSION_REQUIRED', apiCopy.session);
      const result = await executeCommand(
        api,
        user.id,
        path,
        schema,
        options,
        abort.signal,
        setOperation,
        polling,
      );
      setUncertain(false);
      if (result) setOperation(undefined);
      return result;
    } catch (cause) {
      if (!abort.signal.aborted) {
        setError(cause);
        setUncertain(
          !(cause instanceof ApiError) ||
            cause.status === 0 ||
            cause.status === 408 ||
            cause.status >= 500,
        );
        if (cause instanceof ApiError && cause.status === 409)
          setOperation(undefined);
      }
    } finally {
      controller.current = null;
      if (!abort.signal.aborted) setBusy(false);
    }
  }
  return { execute, busy, error, operation, uncertain };
}

export type CommandExecutor = ReturnType<typeof useCommand>['execute'];
