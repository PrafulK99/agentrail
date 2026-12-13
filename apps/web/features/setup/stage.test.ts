import { describe, expect, it } from 'vitest';
import type { OnboardingStep } from '@agentrail/contracts';
import { connectionReturn, stageNotice } from './stage';

const at = (step: OnboardingStep, failed = false) => ({
  step,
  failed,
  readyNotice: false,
});

describe('stage notice', () => {
  it('shows research only on the research pages', () => {
    expect(stageNotice(at('researching'), 'research')).toBe('running');
    expect(stageNotice(at('researching', true), 'research')).toBe('failed');
    // A failed generation must not appear on the research pages.
    expect(stageNotice(at('generating', true), 'research')).toBeNull();
    expect(stageNotice(at('done'), 'research')).toBeNull();
    expect(stageNotice(null, 'research')).toBeNull();
    expect(stageNotice(undefined, 'research')).toBeNull();
  });

  it('shows generation only on the prompt pages', () => {
    expect(stageNotice(at('generating'), 'generation')).toBe('running');
    expect(stageNotice(at('generating', true), 'generation')).toBe('failed');
    // Research still running must not appear on topics or prompts.
    expect(stageNotice(at('researching'), 'generation')).toBeNull();
    expect(stageNotice(at('done'), 'generation')).toBeNull();
  });
});

describe('connection return', () => {
  it('opens the tools screen before setup has started and Integrations after', () => {
    expect(connectionReturn(null)).toBe('/onboarding');
    expect(connectionReturn(at('researching'))).toBe('/integrations');
    expect(connectionReturn(at('done'))).toBe('/integrations');
    // Still reading: leave the vendor's query in place.
    expect(connectionReturn(undefined)).toBeNull();
  });
});
