import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { apiRequest } from '../../api/client';
import { errorMessage } from '../../lib/api-error-message';

/**
 * The shared transport, for the bodies that are not JSON. A route that serves
 * text answers JSON when it has nothing to serve, and a download's error is
 * JSON while its success is bytes; reading either the wrong way shows the
 * user raw JSON, or a download failure as "unconfirmed".
 */

const storedText = z.union([
  z.string(),
  z.object({ unavailable: z.string() }).strict(),
]);

function answer(body: string, status: number, contentType: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() =>
      Promise.resolve(
        new Response(body, {
          status,
          headers: { 'content-type': contentType },
        }),
      ),
    ),
  );
}

beforeEach(() => {
  vi.stubGlobal('window', { location: new URL('https://app.example.com') });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('bodies that are not JSON', () => {
  it('returns stored text as it is, even text that looks like JSON', async () => {
    answer('{"type":"not parsed"}\n', 200, 'text/plain; charset=utf-8');
    await expect(
      apiRequest('token', '/v1/stored', storedText, { accept: 'text' }),
    ).resolves.toBe('{"type":"not parsed"}\n');
  });

  it('parses the JSON a text route answers when it has no text', async () => {
    answer('{"unavailable":"no file"}', 200, 'application/json; charset=utf-8');
    await expect(
      apiRequest('token', '/v1/stored', storedText, { accept: 'text' }),
    ).resolves.toEqual({ unavailable: 'no file' });
  });

  it("reads a download's error as the API's error", async () => {
    answer(
      JSON.stringify({ code: 'NOT_FOUND', message: 'm', requestId: 'r' }),
      404,
      'application/json',
    );
    await expect(
      apiRequest('token', '/v1/download', z.instanceof(Blob), {
        accept: 'blob',
      }),
    ).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
  });
});

describe('a refusal', () => {
  it("is shown in the API's own words", async () => {
    const sentence = 'This person is already a member of the organization.';
    answer(
      JSON.stringify({ code: 'CONFLICT', message: sentence, requestId: 'r' }),
      409,
      'application/json',
    );
    const refusal: unknown = await apiRequest(
      'token',
      '/v1/invitations',
      z.unknown(),
      { method: 'POST', body: {} },
    ).catch((error: unknown) => error);

    expect(errorMessage(refusal)).toBe(sentence);
  });
});
