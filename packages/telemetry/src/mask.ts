// Credentials embedded in connection strings are the one secret that reliably
// reaches error messages and stack frames (pg puts the DSN in its errors).
// Mask those in place rather than discarding the diagnostic entirely.
const CREDENTIAL_URL_PATTERN = /\b([a-z][a-z0-9+.-]*:\/\/)([^\s/@]+)@/gi;

// A Slack incoming webhook's last path segment is its only credential:
// whoever has it posts to the channel. A traced call to it records the path
// (`url.full`, `url.path`, the span's and transaction's name), with or
// without the host, so the path's shape is what is matched.
const SLACK_WEBHOOK_PATH =
  /(\/services\/T[A-Z0-9]+\/B[A-Z0-9]+\/)[^/?#\s"'\\]+/g;

export function maskCredentials(value: string): string {
  return value
    .replace(CREDENTIAL_URL_PATTERN, '$1***@')
    .replace(SLACK_WEBHOOK_PATH, '$1***');
}

export function maskCredentialsDeep<T>(value: T): T {
  if (value === undefined) {
    return value;
  }
  return JSON.parse(maskCredentials(JSON.stringify(value))) as T;
}

// `/r/<token>`: the mount and the token after it, up to the next segment.
const RUN_TOKEN_PATH = /\/r\/[^/?#\s"'\\]+/g;
const WITHOUT_TOKEN = '/r/[run token]';

/**
 * A simulation's run token, which the credential gateway takes in its path
 * (`/r/<token>/…`) and the agent's own output can repeat in a URL.
 */
export function maskRunTokens(value: string): string {
  return value.replace(RUN_TOKEN_PATH, WITHOUT_TOKEN);
}

/**
 * The same rewrite for a log line's error: Pino's line is what CloudWatch
 * keeps and what an error reporter's log feed receives, which no event
 * filter sees.
 */
export function maskRunTokensDeep<T>(value: T): T {
  return value === undefined
    ? value
    : (JSON.parse(maskRunTokens(JSON.stringify(value))) as T);
}
