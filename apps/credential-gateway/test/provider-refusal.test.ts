import { gzipSync } from 'node:zlib';

import { describe, expect, it } from 'vitest';

import {
  classifyRefusal,
  refusalInEvent,
} from '../src/forwarding/provider-refusal.js';

/**
 * Which answers are a refusal, and of which kind, from bodies providers send.
 * The Anthropic credit refusal is measured (2026-11-13, our own key); the
 * rest are each provider's documented examples: Anthropic's errors page,
 * OpenAI's error codes (`insufficient_quota`), Azure OpenAI's quota and
 * limits (`retry-after-ms`), and the Gemini API's rate-limit page
 * (`RESOURCE_EXHAUSTED` with `QuotaFailure` and `RetryInfo`).
 */

const now = Date.parse('2026-11-13T02:14:00.000Z');

const ANTHROPIC_CREDIT =
  '{"type":"error","error":{"type":"invalid_request_error","message":"Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits."}}';

const geminiExhausted = (quotaId: string, retryDelay: string) =>
  JSON.stringify({
    error: {
      code: 429,
      message: 'You exceeded your current quota.',
      status: 'RESOURCE_EXHAUSTED',
      details: [
        {
          '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
          violations: [
            {
              quotaMetric:
                'generativelanguage.googleapis.com/generate_content_requests',
              quotaId,
            },
          ],
        },
        { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay },
      ],
    },
  });

describe('telling a refusal from any other answer', () => {
  // Each row fails if someone breaks that provider's rule: waits out an
  // empty balance (it never clears inside a run), forwards a rate limit,
  // ignores the provider's own time to wait, takes a time of zero or one
  // already past as a wait (the gateway would ask again at once, over and
  // over, for the whole hold), or treats an ordinary 400 -- a request the
  // agent got wrong -- as a refusal.
  it.each([
    {
      name: "Anthropic's empty balance (measured): final, though it is a 400",
      provider: 'anthropic',
      status: 400,
      headers: {},
      body: Buffer.from(ANTHROPIC_CREDIT),
      refusal: { kind: 'final', reason: 'credit' },
    },
    {
      name: 'the same, gzip-compressed as it comes when the agent offers gzip',
      provider: 'anthropic',
      status: 400,
      headers: { 'content-encoding': 'gzip' },
      body: gzipSync(ANTHROPIC_CREDIT),
      refusal: { kind: 'final', reason: 'credit' },
    },
    {
      name: "an Anthropic 400 for the agent's own request: not a refusal",
      provider: 'anthropic',
      status: 400,
      headers: {},
      body: Buffer.from(
        '{"type":"error","error":{"type":"invalid_request_error","message":"max_tokens: Field required"}}',
      ),
      refusal: undefined,
    },
    {
      name: "Anthropic's rate limit, waited for as long as retry-after says",
      provider: 'anthropic',
      status: 429,
      headers: { 'retry-after': '7' },
      body: Buffer.from(
        '{"type":"error","error":{"type":"rate_limit_error","message":"Number of request tokens has exceeded your per-minute rate limit"}}',
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: 7_000 },
    },
    {
      name: "Anthropic's rate limit with only its reset times: the earliest",
      provider: 'anthropic',
      status: 429,
      headers: {
        'anthropic-ratelimit-requests-reset': '2026-11-13T02:14:20Z',
        'anthropic-ratelimit-input-tokens-reset': '2026-11-13T02:14:03Z',
      },
      body: Buffer.from(
        '{"type":"error","error":{"type":"rate_limit_error","message":"rate limited"}}',
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: 3_000 },
    },
    {
      name: 'a retry-after of zero: no time given, so the backoff applies',
      provider: 'anthropic',
      status: 429,
      headers: { 'retry-after': '0' },
      body: Buffer.from(
        '{"type":"error","error":{"type":"rate_limit_error","message":"rate limited"}}',
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: undefined },
    },
    {
      name: 'reset times already past: no time given, so the backoff applies',
      provider: 'anthropic',
      status: 429,
      headers: {
        'anthropic-ratelimit-requests-reset': '2026-11-13T02:13:00Z',
      },
      body: Buffer.from(
        '{"type":"error","error":{"type":"rate_limit_error","message":"rate limited"}}',
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: undefined },
    },
    {
      name: "Anthropic's spend limit: a 429 that is final",
      provider: 'anthropic',
      status: 429,
      headers: {},
      body: Buffer.from(
        '{"type":"error","error":{"type":"rate_limit_error","message":"spend limit reached","details":{"error_code":"enforced_spend_limit_reached"}}}',
      ),
      refusal: { kind: 'final', reason: 'credit' },
    },
    {
      name: "Anthropic's overload, with no time to wait",
      provider: 'anthropic',
      status: 529,
      headers: {},
      body: Buffer.from(
        '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
      ),
      refusal: { kind: 'wait', reason: 'overload', waitMs: undefined },
    },
    {
      name: "Azure OpenAI's rate limit, in its own milliseconds",
      provider: 'openai',
      status: 429,
      headers: { 'retry-after-ms': '1500', 'retry-after': '2' },
      body: Buffer.from(
        '{"error":{"code":"429","message":"Requests to the Responses API have exceeded call rate limit."}}',
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: 1_500 },
    },
    {
      name: 'an out-of-range retry-after-ms (1e16): ignored so backoff applies instead of overflowing Date',
      provider: 'openai',
      status: 429,
      headers: { 'retry-after-ms': '10000000000000000' },
      body: Buffer.from(
        '{"error":{"code":"429","message":"Rate limit exceeded"}}',
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: undefined },
    },
    {
      name: 'an out-of-range retry-after in seconds: ignored so backoff applies',
      provider: 'anthropic',
      status: 429,
      headers: { 'retry-after': '10000000000000000' },
      body: Buffer.from(
        '{"type":"error","error":{"type":"rate_limit_error","message":"rate limited"}}',
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: undefined },
    },
    {
      name: "OpenAI's exhausted quota: a 429 that is final",
      provider: 'openai',
      status: 429,
      headers: {},
      body: Buffer.from(
        '{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","param":null,"code":"insufficient_quota"}}',
      ),
      refusal: { kind: 'final', reason: 'quota' },
    },
    {
      name: "Gemini's per-minute quota: waited for its retryDelay",
      provider: 'google',
      status: 429,
      headers: {},
      body: Buffer.from(
        geminiExhausted('GenerateRequestsPerMinutePerProjectPerModel', '39s'),
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: 39_000 },
    },
    {
      name: "Gemini's retryDelay of 0s: no time given, so the backoff applies",
      provider: 'google',
      status: 429,
      headers: {},
      body: Buffer.from(
        geminiExhausted('GenerateRequestsPerMinutePerProjectPerModel', '0s'),
      ),
      refusal: { kind: 'wait', reason: 'rate_limit', waitMs: undefined },
    },
    {
      name: "Gemini's per-day quota: final, no wait inside a run clears it",
      provider: 'google',
      status: 429,
      headers: {},
      body: Buffer.from(
        geminiExhausted('GenerateRequestsPerDayPerProjectPerModel', '39s'),
      ),
      refusal: { kind: 'final', reason: 'quota' },
    },
    {
      name: "DeepSeek's insufficient balance",
      provider: 'deepseek',
      status: 402,
      headers: {},
      body: Buffer.from('{"error":{"message":"Insufficient Balance"}}'),
      refusal: { kind: 'final', reason: 'credit' },
    },
    {
      name: "Meta's overload, waited for as long as Retry-After says",
      provider: 'meta',
      status: 503,
      headers: { 'retry-after': '3' },
      body: Buffer.alloc(0),
      refusal: { kind: 'wait', reason: 'overload', waitMs: 3_000 },
    },
  ])('$name', ({ provider, status, headers, body, refusal }) => {
    expect(classifyRefusal({ provider, status, headers, body, now })).toEqual(
      refusal,
    );
  });
});

describe('telling a refusal inside an answer that had begun', () => {
  // Fails if someone stops reading one of these shapes: the refusal that
  // ended the agent's turn would never be recorded, and its run blamed on
  // the agent.
  it.each([
    {
      name: "Anthropic's error event",
      event: {
        type: 'error',
        error: { type: 'overloaded_error', message: 'Overloaded' },
      },
      refusal: { reason: 'overload' },
    },
    {
      name: "the Responses API's failed response",
      event: {
        type: 'response.failed',
        response: {
          id: 'resp_1',
          error: { code: 'rate_limit_exceeded', message: 'Rate limit reached' },
        },
      },
      refusal: { reason: 'rate_limit' },
    },
    {
      name: 'a Gemini chunk that is an error, with the status and retry delay it names',
      event: JSON.parse(
        geminiExhausted('GenerateRequestsPerMinutePerProjectPerModel', '9s'),
      ) as unknown,
      refusal: { reason: 'rate_limit', status: 429, waitMs: 9_000 },
    },
    {
      name: 'an error that is no refusal',
      event: {
        type: 'error',
        error: { type: 'api_error', message: 'Internal server error' },
      },
      refusal: undefined,
    },
  ])('$name', ({ event, refusal }) => {
    expect(refusalInEvent(event)).toEqual(refusal);
  });
});
