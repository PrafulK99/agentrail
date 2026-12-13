import type { ErrorOut, KoaContextWithOIDC } from 'oidc-provider';

/**
 * The pages the sign-in server renders itself: the CLI's code
 * pages, the page after it, and the error page. Plain HTML in the web app's
 * colours, with no script and nothing loaded from elsewhere.
 */

function escape(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const STYLE = `
  :root { color-scheme: light dark; --bg: #ffffff; --fg: #0a0a0a; --muted: #6b6b6b; --line: #e5e5e5; --accent: #0a0a0a; --accent-fg: #ffffff; }
  @media (prefers-color-scheme: dark) { :root { --bg: #0a0a0a; --fg: #fafafa; --muted: #a3a3a3; --line: #262626; --accent: #fafafa; --accent-fg: #0a0a0a; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 16px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; padding: 16px; }
  main { width: 100%; max-width: 420px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { margin: 0 0 16px; color: var(--muted); }
  .code { font: 600 24px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace; letter-spacing: 2px; color: var(--fg); margin: 0 0 16px; }
  form input[type="text"] { width: 100%; font: inherit; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; background: transparent; color: var(--fg); margin: 0 0 12px; text-transform: uppercase; }
  .actions { display: flex; gap: 8px; }
  button { font: inherit; padding: 10px 16px; border-radius: 8px; border: 1px solid var(--line); background: transparent; color: var(--fg); cursor: pointer; }
  button.primary { background: var(--accent); color: var(--accent-fg); border-color: var(--accent); }
  .brand { font-weight: 600; margin: 0 0 24px; color: var(--fg); }
`;

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escape(title)} · Agentrail</title>
<style>${STYLE}</style>
</head>
<body><main><p class="brand">Agentrail</p>${body}</main></body>
</html>`;
}

function send(ctx: KoaContextWithOIDC, html: string): void {
  ctx.type = 'html';
  ctx.set('cache-control', 'no-store');
  ctx.body = html;
}

/** `/device` with no code: the person types the code their terminal shows. */
export function userCodeInputPage(
  ctx: KoaContextWithOIDC,
  form: string,
  _out?: ErrorOut,
  error?: Error,
): void {
  const problem =
    error === undefined
      ? ''
      : '<p>That code was not found or has expired. Run agentrail login again for a new one.</p>';
  send(
    ctx,
    page(
      'Sign in to the Agentrail CLI',
      `<h1>Sign in to the Agentrail CLI</h1>
<p>Enter the code shown in your terminal.</p>
${problem}
${form}
<div class="actions"><button class="primary" type="submit" form="op.deviceInputForm">Continue</button></div>`,
    ),
  );
}

/** `/device?user_code=…`: the guard against a code someone else started. */
export function userCodeConfirmPage(
  ctx: KoaContextWithOIDC,
  form: string,
  client: { readonly clientName?: string | undefined },
  _deviceInfo: unknown,
  userCode: string,
): void {
  const app = client.clientName ?? 'this app';
  send(
    ctx,
    page(
      `Sign in to ${app}`,
      `<h1>Sign in to ${escape(app)} with this code?</h1>
<p class="code">${escape(userCode)}</p>
<p>Continue only if you just started this sign-in yourself, as by running <code>agentrail login</code>. Someone who sent you this link could otherwise use Agentrail as you.</p>
${form}
<div class="actions">
<button class="primary" autofocus type="submit" form="op.deviceConfirmForm">Continue</button>
<button type="submit" form="op.deviceConfirmForm" name="abort" value="yes">Cancel</button>
</div>`,
    ),
  );
}

export function successPage(ctx: KoaContextWithOIDC): void {
  send(
    ctx,
    page(
      'Signed in',
      `<h1>You're signed in.</h1><p>Go back to your terminal.</p>`,
    ),
  );
}

/** An error page for the bounce and finish routes, outside the library. */
export function errorDocument(message: string): string {
  return page(
    'Sign-in stopped',
    `<h1>This sign-in could not continue.</h1>
<p>${escape(message)}</p>
<p>Start again from your app.</p>`,
  );
}

/** What the library's error means, said to a person. */
function sentenceOf(out: ErrorOut): string {
  const description = String(out.error_description ?? '');
  switch (out.error) {
    case 'access_denied':
      return 'You declined to connect the app.';
    case 'invalid_client':
      return 'The app asking to connect is not one Agentrail recognises.';
    case 'invalid_target':
      return 'The app asked for a server Agentrail does not have.';
    case 'server_error':
      return 'Something went wrong on our side.';
    default:
      return /session|expired|cookie/iu.test(description)
        ? 'This sign-in has ended, or was started in another browser.'
        : "The app's sign-in request was not one Agentrail can accept.";
  }
}

/** The library's error, in a sentence a person can act on. */
export function errorPage(ctx: KoaContextWithOIDC, out: ErrorOut): void {
  send(
    ctx,
    page(
      'Sign-in stopped',
      `<h1>This sign-in could not continue.</h1>
<p>${escape(sentenceOf(out))}</p>
<p>Start again from your app.</p>`,
    ),
  );
}
