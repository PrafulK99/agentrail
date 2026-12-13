import { describe, expect, it } from 'vitest';
import type { OnboardingStep } from '@agentrail/contracts';
import { routes } from '../../lib/routes';
import { afterOrganizationCreated, onboardingDestination } from './destination';

const at = (step: OnboardingStep, failed = false) => ({
  step,
  failed,
  readyNotice: false,
});

const base = {
  organizationSelected: true,
  creatingNew: false,
  progressSettled: true,
  progress: null,
  canCreate: false,
} as const;

describe('onboarding destination', () => {
  it('shows the workspace form before an organization exists', () => {
    expect(
      onboardingDestination({
        ...base,
        organizationSelected: false,
        progress: undefined,
        progressSettled: false,
        canCreate: undefined,
      }),
    ).toEqual({ kind: 'create' });
  });

  it('shows the form when creating another organization, even after setup started', () => {
    expect(
      onboardingDestination({
        ...base,
        creatingNew: true,
        progress: at('done'),
      }),
    ).toEqual({ kind: 'create' });
  });

  it('shows the tools step only while the selected organization has no row', () => {
    expect(onboardingDestination(base)).toEqual({ kind: 'tools' });
    expect(onboardingDestination({ ...base, canCreate: undefined })).toEqual({
      kind: 'tools',
    });
  });

  it('opens the form for someone who can create once this organization has a row', () => {
    expect(
      onboardingDestination({
        ...base,
        progress: at('done'),
        canCreate: true,
      }),
    ).toEqual({ kind: 'redirect', to: '/onboarding?new=1' });
  });

  it('sends everyone else home once a row exists', () => {
    expect(
      onboardingDestination({ ...base, progress: at('researching') }),
    ).toEqual({ kind: 'redirect', to: '/home' });
  });

  it('waits while the step or the create permission is still unread', () => {
    expect(
      onboardingDestination({
        ...base,
        progressSettled: false,
        progress: undefined,
      }),
    ).toEqual({ kind: 'wait' });
    expect(
      onboardingDestination({
        ...base,
        progress: at('done'),
        canCreate: undefined,
      }),
    ).toEqual({ kind: 'wait' });
  });

  it('does not treat an unreadable step as a started one', () => {
    expect(onboardingDestination({ ...base, progress: undefined })).toEqual({
      kind: 'unavailable',
    });
  });
});

describe('after an organization is created', () => {
  // Fails if someone sends a person who set out from an app's approval on to
  // the tools step, so the app never hears back, or sends everyone else
  // anywhere but the tools step.
  it.each([
    [true, routes.resumeConnect],
    [false, routes.onboarding],
  ])('with an app waiting: %s', (connect, destination) => {
    expect(afterOrganizationCreated({ connect })).toBe(destination);
  });
});
