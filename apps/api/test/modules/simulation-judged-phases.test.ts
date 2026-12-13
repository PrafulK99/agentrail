import { expect, it, vi } from 'vitest';

import type { ModelClient } from '../../src/ports/model-client.js';

import {
  classifyPhases,
  phaseTotals,
} from '../../src/modules/simulation-judging/judged-phases.js';

const scope = { orgId: 'org', workspaceId: 'workspace', runId: 'run' };

// Fails if someone calculates elapsed seconds from the epoch or lets a skewed
// timestamp subtract from the previous phase.
it('uses only usable stream timestamps and clamps backward gaps', () => {
  expect(phaseTotals([]).total_seconds).toBe(0);
  expect(
    phaseTotals([{ at: 'invalid', phase: 'understand' }]).total_seconds,
  ).toBe(0);
  expect(
    phaseTotals([
      { at: '2026-12-01T00:00:00Z', phase: 'research' },
      { at: '2026-12-01T00:00:06Z', phase: 'verify' },
      { at: '2026-12-01T00:00:04Z', phase: 'understand' },
      { at: '2026-12-01T00:00:07Z', phase: 'research' },
    ]),
  ).toMatchObject({
    research_seconds: 6,
    verify_seconds: 0,
    understand_seconds: 3,
    total_seconds: 9,
  });
});

// Fails if someone accepts a reply that leaves a step without a phase.
it('records a malformed classification as failed', async () => {
  const ask = vi.fn().mockResolvedValue({ text: '{"phases":[]}' });
  const models = {
    clientFor: () => ({ provider: 'anthropic' as const, ask }),
    agentAccessFor: vi.fn(),
  };
  expect(
    await classifyPhases(models, scope, [
      { seq: 1, at: '2026-12-01T00:00:00Z', kind: 'msg', content: [] },
    ]),
  ).toMatchObject({ kind: 'failed' });
  expect(ask).toHaveBeenCalledOnce();
});

// Fails if a present but untimed stream is treated like an empty stream.
it('records nonempty streams without usable timestamps as failed', async () => {
  const models = { clientFor: vi.fn(), agentAccessFor: vi.fn() };
  expect(await classifyPhases(models, scope, [])).toMatchObject({
    kind: 'judged',
  });
  expect(
    await classifyPhases(models, scope, [
      { seq: 1, at: 'invalid', kind: 'msg', content: [] },
    ]),
  ).toEqual({
    kind: 'failed',
    cause: 'No recorded step has a usable stream timestamp.',
  });
  expect(models.clientFor).not.toHaveBeenCalled();
});

// Fails if a large row is sent unabridged or the classifier loses its reply headroom.
it('limits the content of each row and leaves room for its phase label', async () => {
  const ask = vi.fn<ModelClient['ask']>().mockResolvedValue({
    text: '{"phases":["research"]}',
    model: 'stub',
    requestId: null,
  });
  const models = {
    clientFor: () => ({ provider: 'anthropic' as const, ask }),
    agentAccessFor: vi.fn(),
  };
  const result = await classifyPhases(models, scope, [
    {
      seq: 1,
      at: '2026-12-01T00:00:00Z',
      kind: 'msg',
      content: [{ type: 'message', text: 'x'.repeat(4_000) }],
    },
  ]);
  expect(result.kind).toBe('judged');
  const question = ask.mock.calls[0]?.[0];
  expect(question?.user).toContain('msg');
  expect(question?.user.length).toBeLessThan(425);
  expect(question?.maxTokens).toBe(138);
});
