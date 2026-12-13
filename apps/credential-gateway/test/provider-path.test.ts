import { describe, expect, it } from 'vitest';

import { allowsProviderPath, pathOf } from '../src/admission/provider-path.js';

describe('provider path allowlist', () => {
  it('strips query parameters from the raw target without decoding', () => {
    expect(pathOf('/v1/messages?beta=true&key=secret')).toBe('/v1/messages');
    expect(pathOf('/v1/%6dessages?x=1')).toBe('/v1/%6dessages');
    expect(pathOf('/v1/messages')).toBe('/v1/messages');
  });

  it('admits measured inference and read-only paths per provider', () => {
    const allowed: Array<{
      provider: string;
      method: string;
      target: string;
      transport?: 'http' | 'websocket';
    }> = [
      {
        provider: 'anthropic',
        method: 'POST',
        target: '/v1/messages?beta=true',
      },
      {
        provider: 'anthropic',
        method: 'POST',
        target: '/v1/messages/count_tokens',
      },
      { provider: 'anthropic', method: 'GET', target: '/v1/models' },
      { provider: 'anthropic', method: 'HEAD', target: '/api/hello' },
      { provider: 'deepseek', method: 'POST', target: '/v1/messages' },
      {
        provider: 'deepseek',
        method: 'POST',
        target: '/v1/messages/count_tokens',
      },
      { provider: 'deepseek', method: 'GET', target: '/v1/models' },
      { provider: 'openai', method: 'POST', target: '/v1/responses' },
      { provider: 'openai', method: 'POST', target: '/v1/chat/completions' },
      { provider: 'openai', method: 'GET', target: '/v1/models' },
      {
        provider: 'openai',
        method: 'GET',
        target: '/v1/responses?api-version=2025-04-01-preview',
        transport: 'websocket',
      },
      { provider: 'xai', method: 'POST', target: '/v1/responses' },
      { provider: 'xai', method: 'POST', target: '/v1/chat/completions' },
      { provider: 'xai', method: 'GET', target: '/v1/models' },
      { provider: 'xai', method: 'GET', target: '/v1/language-models' },
      { provider: 'xai', method: 'GET', target: '/v1/api-key' },
      { provider: 'meta', method: 'POST', target: '/v1/messages' },
      { provider: 'meta', method: 'POST', target: '/v1/responses' },
      { provider: 'meta', method: 'POST', target: '/v1/chat/completions' },
      { provider: 'meta', method: 'GET', target: '/v1/models' },
      {
        provider: 'google',
        method: 'POST',
        target: '/v1beta/models/gemini-2.5-pro:generateContent',
      },
      {
        provider: 'google',
        method: 'POST',
        target:
          '/v1beta/models/gemini-2.5_flash.preview:streamGenerateContent?alt=sse',
      },
      {
        provider: 'google',
        method: 'POST',
        target: '/v1beta/models/gemini-2.5-pro:countTokens',
      },
      { provider: 'google', method: 'GET', target: '/v1beta/models' },
      {
        provider: 'cursor',
        method: 'POST',
        target: '/auth/exchange_user_api_key',
      },
      {
        provider: 'cursor',
        method: 'POST',
        target: '/aiserver.v1.AiService/GetUsableModels',
      },
      {
        provider: 'cursor',
        method: 'POST',
        target: '/aiserver.v1.ServerConfigService/GetServerConfig',
      },
      {
        provider: 'cursor',
        method: 'POST',
        target: '/aiserver.v1.AnalyticsService/TrackEvents',
      },
      {
        provider: 'cursor',
        method: 'POST',
        target: '/agent.v1.AgentService/RunSSE',
      },
      {
        provider: 'cursor',
        method: 'POST',
        target: '/agent.v1.AgentService/BidiAppend',
      },
    ];

    for (const entry of allowed) {
      expect(
        allowsProviderPath({
          provider: entry.provider,
          method: entry.method,
          target: entry.target,
          transport: entry.transport ?? 'http',
        }),
        `${entry.provider} ${entry.method} ${entry.target}`,
      ).toBe(true);
    }
  });

  it('refuses percent-encoding, traversal, double slashes, trailing slashes, wrong methods, and admin routes', () => {
    const refused: Array<{
      provider: string;
      method: string | undefined;
      target: string;
      transport?: 'http' | 'websocket';
    }> = [
      // Percent-encoded characters and traversal
      { provider: 'anthropic', method: 'POST', target: '/v1/%6dessages' },
      {
        provider: 'anthropic',
        method: 'POST',
        target: '/v1/messages%2f..%2forganizations',
      },
      { provider: 'anthropic', method: 'POST', target: '/v1/../v1/messages' },
      {
        provider: 'openai',
        method: 'POST',
        target: '/v1/responses/../../v1/files',
      },
      // Double slashes and trailing slashes
      { provider: 'anthropic', method: 'POST', target: '//v1/messages' },
      { provider: 'anthropic', method: 'POST', target: '/v1/messages/' },
      { provider: 'xai', method: 'GET', target: '/v1/models/' },
      {
        provider: 'cursor',
        method: 'POST',
        target: '/agent.v1.AgentService/RunSSE/',
      },
      // Wrong HTTP methods
      { provider: 'anthropic', method: 'GET', target: '/v1/messages' },
      { provider: 'openai', method: 'GET', target: '/v1/responses' },
      { provider: 'xai', method: 'POST', target: '/v1/api-key' },
      { provider: 'xai', method: 'DELETE', target: '/v1/api-key' },
      { provider: 'openai', method: 'DELETE', target: '/v1/models' },
      { provider: 'anthropic', method: 'GET', target: '/api/hello' },
      { provider: 'anthropic', method: undefined, target: '/v1/messages' },
      // Admin, billing, key management, and file upload routes
      {
        provider: 'openai',
        method: 'POST',
        target: '/v1/organization/api_keys',
      },
      { provider: 'openai', method: 'GET', target: '/v1/organization/costs' },
      { provider: 'openai', method: 'POST', target: '/v1/files' },
      { provider: 'anthropic', method: 'POST', target: '/v1/messages/batches' },
      { provider: 'xai', method: 'POST', target: '/v1/management/api-keys' },
      { provider: 'cursor', method: 'POST', target: '/auth/delete_account' },
      { provider: 'cursor', method: 'POST', target: '/api/billing/portal' },
      {
        provider: 'cursor',
        method: 'POST',
        target: '/aiserver.v1.AiService/../auth/exchange_user_api_key',
      },
      // WebSocket refusals
      {
        provider: 'openai',
        method: 'GET',
        target: '/v1/chat/completions',
        transport: 'websocket',
      },
      {
        provider: 'openai',
        method: 'GET',
        target: '/v1/realtime',
        transport: 'websocket',
      },
      {
        provider: 'openai',
        method: 'POST',
        target: '/v1/responses',
        transport: 'websocket',
      },
      {
        provider: 'anthropic',
        method: 'GET',
        target: '/v1/messages',
        transport: 'websocket',
      },
      {
        provider: 'xai',
        method: 'GET',
        target: '/v1/responses',
        transport: 'websocket',
      },
      // Google regex edge cases
      {
        provider: 'google',
        method: 'POST',
        target: '/v1beta/models/.hidden:generateContent',
      },
      {
        provider: 'google',
        method: 'POST',
        target: '/v1beta/models/gemini-2.5-pro:embedContent',
      },
      {
        provider: 'google',
        method: 'POST',
        target: '/v1beta/models/gemini-2.5-pro:generateContent/extra',
      },
      {
        provider: 'google',
        method: 'POST',
        target: '/v1beta/models/a/b:generateContent',
      },
      { provider: 'google', method: 'POST', target: '/v1beta/files' },
      // Unknown provider
      { provider: 'unknown', method: 'POST', target: '/v1/messages' },
    ];

    for (const entry of refused) {
      expect(
        allowsProviderPath({
          provider: entry.provider,
          method: entry.method,
          target: entry.target,
          transport: entry.transport ?? 'http',
        }),
        `${entry.provider} ${String(entry.method)} ${entry.target} (${entry.transport ?? 'http'})`,
      ).toBe(false);
    }
  });
});
