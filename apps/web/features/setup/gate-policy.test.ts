import { describe, expect, it } from 'vitest';
import type { OnboardingStep } from '@agentrail/contracts';
import { productGate, setupPageGate } from './gate-policy';

const at = (step: OnboardingStep, failed = false) => ({
  step,
  failed,
  readyNotice: false,
});

describe('product gate', () => {
  it.each([
    // No row yet: the tools screen is still open.
    [true, null, { kind: 'redirect', to: '/onboarding' }],
    // A row opens the product, including a running or failed stage.
    [true, at('researching'), { kind: 'show' }],
    [true, at('researching', true), { kind: 'show' }],
    [true, at('generating', true), { kind: 'show' }],
    [true, at('done'), { kind: 'show' }],
    // Still reading: nothing renders yet.
    [false, undefined, { kind: 'wait' }],
    // An unreadable step is not a started one.
    [true, undefined, { kind: 'unavailable' }],
  ] as const)('settled %s, %j', (settled, progress, decision) => {
    expect(productGate(settled, progress)).toEqual(decision);
  });
});

describe('setup page gate', () => {
  it.each([
    [true, null, { kind: 'show' }],
    // Any row has left the tools screen.
    [true, at('researching', true), { kind: 'redirect', to: '/home' }],
    [true, at('generating'), { kind: 'redirect', to: '/home' }],
    [true, at('done'), { kind: 'redirect', to: '/home' }],
    [false, undefined, { kind: 'wait' }],
    [true, undefined, { kind: 'unavailable' }],
  ] as const)('settled %s, %j', (settled, progress, decision) => {
    expect(setupPageGate(settled, progress)).toEqual(decision);
  });
});
