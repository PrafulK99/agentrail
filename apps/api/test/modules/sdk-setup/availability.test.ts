import { describe, expect, it } from 'vitest';

import { sdkSetupAvailable } from '../../../src/modules/sdk-setup/availability.js';
import { loadConfig } from '../../../src/plugins/config.js';

/** The switch and its organization allowlist. */

const ORG = '0a000000-0000-7000-8000-0000000000a1';
const OTHER = '01a1ee24-358c-73d4-8bba-944f0d2af917';

const environment = {
  APP_ENV: 'test',
  DATABASE_URL: 'postgresql://argus:argus@localhost:5432/argus',
  CORS_ALLOWED_ORIGINS: 'http://localhost:3000',
  DATABASE_POOL_MAX: '5',
  DATABASE_CONNECTION_TIMEOUT_MS: '5000',
  DATABASE_IDLE_TIMEOUT_MS: '30000',
  SIMULATION_RUN_TOKEN_SECRET: 'a-secret-long-enough-for-an-hmac-0123456789',
  SIMULATION_RUNNER_SECRET: 'another-secret-long-enough-for-an-hmac-0123',
  SIMULATION_GATEWAY_BASE_URL: 'http://gateway.test:3002',
};
const github = {
  WEB_APP_URL: 'https://app.example.com',
  GITHUB_APP_ID: '123456',
  GITHUB_APP_SLUG: 'agentrail-test',
  GITHUB_APP_PRIVATE_KEY:
    '-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----',
  GITHUB_APP_CLIENT_ID: 'Iv1.example',
  GITHUB_APP_CLIENT_SECRET: 'client-secret',
  GITHUB_APP_WEBHOOK_SECRET: 'webhook-secret',
  // Where a setup attempt's instructions point the SDKs: needed with the switch on.
  API_PUBLIC_URL: 'https://api.example.com',
};

const switchOf = (extra: Record<string, string>) =>
  loadConfig({ ...environment, ...github, ...extra }).sdkSetup;

describe('whether setup is available to an organization', () => {
  // Fails if someone reads the allowlist set as everyone, unset as no one,
  // or lets the switch off be overridden by a listed organization.
  it.each([
    ['off, listed or not', { SDK_SETUP_ORG_IDS: ORG }, ORG, false],
    [
      'on with no list, for everyone',
      { SDK_SETUP_ENABLED: 'true' },
      OTHER,
      true,
    ],
    [
      'on with a list, for a listed organization',
      { SDK_SETUP_ENABLED: 'true', SDK_SETUP_ORG_IDS: `${OTHER},${ORG}` },
      ORG,
      true,
    ],
    [
      'on with a list, not for any other',
      { SDK_SETUP_ENABLED: 'true', SDK_SETUP_ORG_IDS: ORG },
      OTHER,
      false,
    ],
  ])('is %s', (_case, extra, orgId, available) => {
    expect(sdkSetupAvailable(switchOf(extra), orgId)).toBe(available);
  });

  // Fails if someone lets an allowlist whose meaning is unclear start the
  // API: read as no one or as everyone, it would open or close setup for
  // organizations nobody chose.
  it.each([
    ['an empty value', '', /lists no organization/],
    ['only commas', ',', /lists no organization/],
    ['an empty entry', `${ORG},,${OTHER}`, /empty entry/],
    ['a trailing comma', `${ORG},`, /empty entry/],
    [
      'an uppercase id',
      ORG.toUpperCase(),
      /entry 1 is not a lowercase organization id/,
    ],
    ['a name', `${ORG},acme`, /entry 2 is not a lowercase organization id/],
  ])('refuses to start on %s', (_case, value, message) => {
    expect(() =>
      switchOf({ SDK_SETUP_ENABLED: 'true', SDK_SETUP_ORG_IDS: value }),
    ).toThrow(message);
  });

  // Fails if someone lets the switch on start without the GitHub App:
  // every setup page would then fail at an Admin's first click.
  it('refuses the switch on without the GitHub App', () => {
    expect(() =>
      loadConfig({ ...environment, SDK_SETUP_ENABLED: 'true' }),
    ).toThrow('SDK_SETUP_ENABLED is on, so the GitHub App settings');
    expect(loadConfig(environment).sdkSetup).toEqual({
      enabled: false,
      organizationIds: null,
    });
  });

  // Fails if someone reads a mistyped switch as on, or reads it without a
  // word on stderr.
  it('keeps a value that is no boolean off, and names it', () => {
    const config = loadConfig({
      ...environment,
      ...github,
      SDK_SETUP_ENABLED: 'yes please',
    });
    expect(config.sdkSetup?.enabled).toBe(false);
    expect(config.configurationDiagnostics).toContain('SDK_SETUP_ENABLED');
  });
});
