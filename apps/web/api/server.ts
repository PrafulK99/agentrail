import 'server-only';

import { z } from 'zod';
import { apiRequest, type ApiRequest } from './client';

export function serverApiRequest<T>(
  token: string,
  path: string,
  schema: z.ZodType<T>,
  options?: ApiRequest,
) {
  return apiRequest(
    token,
    path,
    schema,
    options,
    z.url().parse(process.env.API_INTERNAL_URL),
    '',
  );
}
