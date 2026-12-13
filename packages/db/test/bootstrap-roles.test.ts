import { describe, expect, it } from 'vitest';

import { readBootstrapEnvironment } from '../src/bootstrap-roles.js';

const secret = (username: string) =>
  JSON.stringify({ username, password: `${username}-password` });

const environment = {
  DATABASE_HOST: 'argus-dev.example.rds.amazonaws.test',
  DATABASE_NAME: 'argus',
  MASTER_SECRET_JSON: secret('argus_admin'),
  APP_SECRET_JSON: secret('argus_app'),
  MIGRATOR_SECRET_JSON: secret('argus_migrator'),
  READONLY_SECRET_JSON: secret('argus_readonly'),
};

describe('bootstrap task environment', () => {
  it('reads the task definition keys', () => {
    expect(
      readBootstrapEnvironment({
        ...environment,
        RESET_PASSWORD_ROLE: 'argus_app',
      }),
    ).toMatchObject({
      host: 'argus-dev.example.rds.amazonaws.test',
      database: 'argus',
      app: { username: 'argus_app', password: 'argus_app-password' },
      resetPasswordRole: 'argus_app',
    });
  });

  it('rejects a malformed secret without repeating its contents', () => {
    expect(() =>
      readBootstrapEnvironment({
        ...environment,
        APP_SECRET_JSON: '{"username":"argus_app","password":"s3cret"',
      }),
    ).toThrow(/^APP_SECRET_JSON is not valid JSON$/);
    expect(() =>
      readBootstrapEnvironment({
        ...environment,
        MIGRATOR_SECRET_JSON: '{"user":"argus_migrator"}',
      }),
    ).toThrow(
      'MIGRATOR_SECRET_JSON must be an object with username and password',
    );
  });
});
