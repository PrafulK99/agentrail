const POST_PATHS = new Map<string, ReadonlySet<string>>([
  ['anthropic', new Set(['/v1/messages', '/v1/messages/count_tokens'])],
  ['deepseek', new Set(['/v1/messages', '/v1/messages/count_tokens'])],
  ['openai', new Set(['/v1/responses', '/v1/chat/completions'])],
  ['xai', new Set(['/v1/responses', '/v1/chat/completions'])],
  ['meta', new Set(['/v1/chat/completions', '/v1/responses', '/v1/messages'])],
  ['cursor', new Set(['/auth/exchange_user_api_key'])],
]);

const GET_PATHS = new Map<string, ReadonlySet<string>>([
  ['anthropic', new Set(['/v1/models'])],
  ['deepseek', new Set(['/v1/models'])],
  ['openai', new Set(['/v1/models'])],
  ['xai', new Set(['/v1/models', '/v1/language-models', '/v1/api-key'])],
  ['meta', new Set(['/v1/models'])],
  ['google', new Set(['/v1beta/models'])],
]);

const HEAD_PATHS = new Map<string, ReadonlySet<string>>([
  ['anthropic', new Set(['/api/hello'])],
]);

const GOOGLE_INFERENCE_PATH =
  /^\/v1beta\/models\/[a-zA-Z0-9][a-zA-Z0-9._-]*:(?:generateContent|streamGenerateContent|countTokens)$/;

const CURSOR_RPC_PATH =
  /^\/(?:agent\.v1|aiserver\.v1)\.[A-Za-z][A-Za-z0-9]*\/[A-Za-z][A-Za-z0-9]*$/;

export function pathOf(target: string): string {
  const query = target.indexOf('?');
  return query === -1 ? target : target.slice(0, query);
}

/** Compare the raw pathname before URL normalization or adding an upstream prefix. */
export function allowsProviderPath(input: {
  provider: string;
  method: string | undefined;
  target: string;
  transport: 'http' | 'websocket';
}): boolean {
  const path = pathOf(input.target);
  if (input.transport === 'websocket') {
    return (
      input.method === 'GET' &&
      input.provider === 'openai' &&
      path === '/v1/responses'
    );
  }
  if (input.method === 'GET') {
    return GET_PATHS.get(input.provider)?.has(path) === true;
  }
  if (input.method === 'HEAD') {
    return HEAD_PATHS.get(input.provider)?.has(path) === true;
  }
  if (input.method !== 'POST') return false;
  if (input.provider === 'google') {
    return GOOGLE_INFERENCE_PATH.test(path);
  }
  if (input.provider === 'cursor') {
    return (
      POST_PATHS.get('cursor')?.has(path) === true || CURSOR_RPC_PATH.test(path)
    );
  }
  return POST_PATHS.get(input.provider)?.has(path) === true;
}
