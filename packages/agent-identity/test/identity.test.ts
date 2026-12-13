import { expect, it } from 'vitest';

import {
  agentOfCliAgent,
  agentOfClient,
  agentOfOAuthClient,
  agentOfUserAgent,
  CANARY_AGENT_SIGNERS,
  declaredCrawlerOf,
  isKnownAgentName,
  SDK_DEFAULT_SIGNERS,
  signerOf,
} from '../src/index.js';

// Fails if the outer fetcher outranks the harness.
it('keeps the nested harness and its version', () => {
  expect(agentOfUserAgent('Claude-User (claude-code/2.1)')).toMatchObject({
    agent: { name: 'Claude Code', type: 'harness' },
    version: '2.1',
  });
});

// Fails if MCP client names become case sensitive.
it('matches whole MCP names without case', () => {
  expect(agentOfClient('CoDeX')?.name).toBe('Codex');
  expect(agentOfClient('other-codex')).toBeNull();
  expect(isKnownAgentName('Codex')).toBe(true);
  expect(isKnownAgentName('other-codex')).toBe(false);
});

// Fails if Cowork loses its harness mapping.
it('maps CLI modes to their harness', () => {
  expect(agentOfCliAgent('cowork')?.name).toBe('Claude Code');
  expect(agentOfCliAgent('augment-cli')).toBeNull();
});

// Fails if OAuth matching trusts the entire host.
it('requires the registered HTTPS metadata path', () => {
  expect(
    agentOfOAuthClient('https://chatgpt.com/oauth/codex/client')?.name,
  ).toBe('Codex');
  expect(agentOfOAuthClient('https://chatgpt.com/oauth/other')).toBeNull();
  expect(
    agentOfOAuthClient('http://chatgpt.com/oauth/codex/client'),
  ).toBeNull();
});

// Fails if crawler declarations override known agents.
it('reads unlisted crawler names and defers to catalog entries', () => {
  const read = (ua: string) => declaredCrawlerOf(ua, () => true, 128);
  expect(read('Mozilla/5.0 (compatible; ExampleBot/1.0)')).toEqual({
    name: 'ExampleBot',
  });
  expect(read('ExampleSpider/1.0')).toEqual({ name: 'ExampleSpider' });
  expect(read('Claude-User (+https://example.com/bot)')).toBeNull();
  expect(read('Mozilla/5.0 HeadlessChrome/1.0')).toBeNull();
});

// Fails if a recognized directory becomes a default without review.
it('limits SDK directory access to the six existing defaults', () => {
  expect(SDK_DEFAULT_SIGNERS).toEqual([
    'chatgpt.com',
    'openai.com',
    'google.com',
    'anthropic.com',
    'claude.ai',
    'perplexity.ai',
  ]);
  for (const host of SDK_DEFAULT_SIGNERS) {
    expect(signerOf(host)?.host).toBe(host);
    expect(signerOf('keys.' + host)?.host).toBe(host);
  }
});

// Fails if an operator apex replaces a fetcher or descendants inherit trust.
it('restricts opt-in verification to exact personal agent and fetcher hosts', () => {
  expect(CANARY_AGENT_SIGNERS).toEqual([
    'muse.ai',
    'api.manus.im',
    'cursorusercontent.com',
    'shap-user.parallel.ai',
    'exauser.crawler.exa.ai',
    'exauser-images.crawler.exa.ai',
  ]);
  for (const host of CANARY_AGENT_SIGNERS) {
    expect(signerOf(host)).toMatchObject({ host, exact: true });
    expect(signerOf('keys.' + host)).toBeNull();
  }
  for (const apex of ['parallel.ai', 'exa.ai'])
    expect(signerOf(apex)).toBeNull();
});
