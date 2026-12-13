import axios from 'axios';
import { publicErrorResponseSchema } from '@agentrail/contracts';
import { z } from 'zod';
import { apiCopy } from '../copy/api';
import { ApiError } from './errors';

export interface ApiRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  signal?: AbortSignal;
  idempotencyKey?: string;
  /** Endpoint-specific capabilities; transport-owned credentials take precedence. */
  headers?: Readonly<Record<string, string>>;
  /**
   * What a successful body is. `json` (the default) is parsed; `text` is
   * parsed only when the response says it is JSON, and is otherwise the text
   * itself; `blob` is the bytes, for a file to save. Errors are always JSON.
   */
  accept?: 'json' | 'text' | 'blob';
}
export type Api = <T>(
  path: string,
  schema: z.ZodType<T>,
  options?: ApiRequest,
) => Promise<T>;

// The shared transport uses no-store for browser and server requests.
const client = axios.create({
  adapter: 'fetch',
  fetchOptions: { cache: 'no-store' },
  responseType: 'text',
  transformResponse: [(data: unknown) => data],
  validateStatus: () => true,
});

export async function apiRequest<T>(
  token: string,
  path: string,
  schema: z.ZodType<T>,
  options: ApiRequest = {},
  origin = window.location.origin,
  prefix = '/api',
): Promise<T> {
  const url = new URL(path, origin);
  if (url.origin !== new URL(origin).origin || !url.pathname.startsWith('/v1/'))
    throw new ApiError(0, 'INVALID_API_PATH', apiCopy.unavailable);
  const headers: Record<string, string | false> = {
    ...options.headers,
    Authorization: `Bearer ${token}`,
    // Axios otherwise adds a form content type to bodyless POST requests.
    'Content-Type': options.body === undefined ? false : 'application/json',
  };
  if (options.idempotencyKey)
    headers['Idempotency-Key'] = options.idempotencyKey;
  try {
    const response = await client.request<unknown>({
      url: new URL(prefix + url.pathname + url.search, origin).href,
      ...(prefix ? {} : { withCredentials: false }),
      method: options.method ?? 'GET',
      headers,
      ...(options.body !== undefined
        ? { data: JSON.stringify(options.body) }
        : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.accept === 'blob' ? { responseType: 'blob' as const } : {}),
    });
    return await parseResponse(
      response.status,
      response.data,
      schema,
      bodyOf(options.accept, response.headers['content-type']),
    );
  } catch (error) {
    if (axios.isCancel(error)) throw new DOMException('Aborted', 'AbortError');
    if (error instanceof ApiError) throw error;
    throw new ApiError(0, 'API_REQUEST_FAILED', apiCopy.unavailable);
  }
}
// A text route answers JSON when it has no text to give, and says so.
function bodyOf(
  accept: ApiRequest['accept'],
  contentType: unknown,
): 'json' | 'text' | 'blob' {
  if (accept !== 'text') return accept ?? 'json';
  return String(contentType).startsWith('application/json') ? 'json' : 'text';
}

async function parseResponse<T>(
  status: number,
  raw: unknown,
  schema: z.ZodType<T>,
  body: 'json' | 'text' | 'blob',
): Promise<T> {
  const ok = status >= 200 && status < 300;
  if (ok && body !== 'json') {
    const parsed = schema.safeParse(raw);
    if (!parsed.success)
      throw new ApiError(0, 'UNCONFIRMED_RESPONSE', apiCopy.unconfirmed);
    return parsed.data;
  }
  // A download's error arrives as bytes too, and is JSON like any other.
  const text = raw instanceof Blob ? await raw.text() : raw;
  const unreadable = () =>
    ok
      ? new ApiError(0, 'UNCONFIRMED_RESPONSE', apiCopy.unconfirmed)
      : new ApiError(status, 'API_REQUEST_FAILED', apiCopy.unavailable);
  if (typeof text !== 'string') throw unreadable();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw unreadable();
  }
  if (!ok) {
    const parsed = publicErrorResponseSchema.safeParse(data);
    throw parsed.success
      ? new ApiError(
          status,
          parsed.data.code,
          parsed.data.message,
          parsed.data.requestId,
        )
      : new ApiError(status, 'API_REQUEST_FAILED', apiCopy.unavailable);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success)
    throw new ApiError(0, 'UNCONFIRMED_RESPONSE', apiCopy.unconfirmed);
  return parsed.data;
}
