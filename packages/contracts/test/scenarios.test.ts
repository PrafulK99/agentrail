import { describe, expect, it } from 'vitest';
import {
  scenarioWriteRequestSchema,
  scenarioUpdateRequestSchema,
} from '../src/scenarios.js';

const mailerScenario = {
  productKey: 'mailer',
  workflowId: null,
  topicId: '019a56bd-a123-7123-8123-123456789abc',
  kind: 'named',
  competitorKey: null,
  ask: 'Use Mailer to send a welcome email.',
  persona: null,
  heldOut: false,
  tagIds: [],
  agentModelIds: [],
};

describe('scenario persona writes', () => {
  // Fails if writes pass blank personas to PostgreSQL or preserve padding rejected by its constraint.
  it.each([
    { persona: null, expected: null },
    { persona: 'Email administrator', expected: 'Email administrator' },
    { persona: ' Email administrator ', expected: 'Email administrator' },
  ])('stores canonical persona $persona', ({ persona, expected }) => {
    expect(
      scenarioWriteRequestSchema.parse({ ...mailerScenario, persona }).persona,
    ).toBe(expected);
  });
  it.each(['', ' ', '   '])('refuses blank persona %j', (persona) => {
    expect(
      scenarioWriteRequestSchema.safeParse({ ...mailerScenario, persona })
        .success,
    ).toBe(false);
  });
  // Fails if an update normalizes or rejects the persisted persona used as its optimistic precondition.
  it.each(['\tEmail administrator\n', '\t'])(
    'preserves exact base-state persona %j when correcting it',
    (persona) => {
      const parsed = scenarioUpdateRequestSchema.parse({
        ...mailerScenario,
        persona: ' Email administrator ',
        baseVersionId: '019a56bd-a123-7123-8123-123456789abd',
        baseState: { ...mailerScenario, persona },
      });
      expect(parsed.baseState.persona).toBe(persona);
      expect(parsed.persona).toBe('Email administrator');
    },
  );
});
