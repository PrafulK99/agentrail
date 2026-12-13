'use client';
import { useCallback, useContext } from 'react';
import { useAccessToken, useSession } from '@agentrail/web-auth';
import type { z } from 'zod';
import { apiRequest, type ApiRequest } from '../../api/client';
import { ApiError } from '../../api/errors';
import { apiCopy } from '../../copy/api';
import { TourRequestContext } from '../tour-request-context';
import { tokenMatchesSession } from './token-identity';
import { isSessionRetired, retireSession } from './session-events';

export function useApi() {
  const inTour = useContext(TourRequestContext);
  const { getAccessToken, refresh } = useAccessToken();
  const { user, sessionId, organizationId } = useSession();
  const userId = user?.id;
  return useCallback(
    async <T>(path: string, schema: z.ZodType<T>, options: ApiRequest = {}) => {
      const requestPath = inTour ? tourRequestPath(path, options.method) : path;
      const assertActive = () => {
        if (isSessionRetired())
          throw new ApiError(401, 'SESSION_CHANGED', apiCopy.session);
      };
      assertActive();
      const assertIdentity = (value: string) => {
        assertActive();
        if (
          !tokenMatchesSession(value, { userId, sessionId, organizationId })
        ) {
          retireSession();
          throw new ApiError(401, 'SESSION_CHANGED', apiCopy.session);
        }
      };
      const token = await getAccessToken();
      if (!token) throw new ApiError(401, 'SESSION_REQUIRED', apiCopy.session);
      assertIdentity(token);
      try {
        const result = await apiRequest(token, requestPath, schema, options);
        assertActive();
        return result;
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          error.status !== 401 ||
          isSessionRetired() ||
          (options.method && options.method !== 'GET')
        )
          throw error;
        const nextToken = await refresh();
        if (!nextToken)
          throw new ApiError(401, 'SESSION_REQUIRED', apiCopy.session);
        assertIdentity(nextToken);
        const result = await apiRequest(
          nextToken,
          requestPath,
          schema,
          options,
        );
        assertActive();
        return result;
      }
    },
    [getAccessToken, refresh, userId, sessionId, organizationId, inTour],
  );
}

function tourRequestPath(path: string, method: string = 'GET') {
  if (method.toUpperCase() !== 'GET') {
    throw new ApiError(403, 'PRODUCT_TOUR_READ_ONLY', apiCopy.tourReadOnly);
  }
  const workspace = /^\/v1\/workspaces\/[^/?]+(\/.*)$/.exec(path);
  const candidate = workspace
    ? `/v1/product-tour${workspace[1]}`
    : path.startsWith('/v1/simulation-starter-repositories?')
      ? path.replace('/v1/', '/v1/product-tour/')
      : path;
  if (candidate.startsWith('/v1/product-tour/')) {
    const url = new URL(candidate, 'https://example.com');
    if (url.pathname.startsWith('/v1/product-tour/')) return candidate;
  }
  throw new ApiError(403, 'PRODUCT_TOUR_UNAVAILABLE', apiCopy.tourUnavailable);
}
