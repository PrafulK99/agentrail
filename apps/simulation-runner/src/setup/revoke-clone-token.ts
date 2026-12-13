/** The read access an SDK setup was handed for its clone would not go. */
export class CloneRevokeError extends Error {
  override readonly name = 'CloneRevokeError';
}

const REVOKE_TIMEOUT_MS = 10_000;

/**
 * Gives up a setup's read token once its clone has ended, however it ended:
 * GitHub's
 * `DELETE /installation/token`, sent with the token itself. Ported from
 * #514's `source/revoke-source.ts` (`d67be476d`).
 *
 * Tidiness with a deadline behind it: the token expires within the hour
 * whatever happens here, it never reached the agent's container, and the
 * clone's container is gone. So a refusal is reported, at `error` with the
 * attempt's ids, and the attempt goes on.
 */
export async function revokeCloneToken(
  clone: { readonly token: string; readonly revokeUrl: string },
  report: (error: CloneRevokeError) => void,
  fetchImpl: typeof globalThis.fetch = globalThis.fetch,
): Promise<void> {
  try {
    const response = await fetchImpl(clone.revokeUrl, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${clone.token}`,
        accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS),
    });
    await response.body?.cancel();
    if (!response.ok) {
      report(
        new CloneRevokeError(
          `revoking the clone's read token answered ${String(response.status)}`,
        ),
      );
    }
  } catch (error: unknown) {
    // A fetch fails as a TypeError (the network) or a timeout's
    // DOMException; anything else is ours and goes on up.
    if (!(error instanceof TypeError) && !isTimeout(error)) throw error;
    report(
      new CloneRevokeError(
        `revoking the clone's read token failed: ${error.message}`,
        { cause: error },
      ),
    );
  }
}

function isTimeout(error: unknown): error is DOMException {
  return (
    error instanceof DOMException &&
    (error.name === 'TimeoutError' || error.name === 'AbortError')
  );
}
