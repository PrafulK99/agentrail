import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

// The deploy pipes `argus/<env>/api` into this command and stops on its exit
// status, so the status and what it prints are the contract.
const apiRoot = fileURLToPath(new URL('../..', import.meta.url));

function check(input: string, requiredKeys: readonly string[] = []) {
  const run = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx/esm',
      'src/cli/check-deployed-secret.ts',
      ...requiredKeys,
    ],
    { cwd: apiRoot, input, encoding: 'utf8', env: { PATH: process.env.PATH } },
  );
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

const privateText = 'https://github.com/apps/agentrail-private-name';

// Fails if someone stops the exit status failing the deploy, drops a refused
// key's name, prints a value, checks keys the schema does not read, or lets
// the JSON parser's message (which quotes the secret) reach the log.
it.each([
  [
    'refused values',
    JSON.stringify({
      GITHUB_APP_SLUG: privateText,
      GITHUB_APP_ID: '123456',
      NOT_AN_API_SETTING: 'anything',
    }),
    ['DATABASE_URL'],
    1,
    ['GITHUB_APP_SLUG', 'DATABASE_URL is required', '2 value(s)'],
  ],
  [
    'values the API accepts',
    JSON.stringify({ GITHUB_APP_SLUG: 'agentrail', NOT_AN_API_SETTING: '' }),
    [],
    0,
    ['2 keys checked'],
  ],
  [
    'text that is not JSON',
    `{"GITHUB_APP_SLUG": "${privateText}`,
    [],
    1,
    ['The API secret is not a JSON object of strings'],
  ],
] as const)(
  'exits %s with the right status, naming keys and never values',
  (_name, input, requiredKeys, status, named) => {
    const result = check(input, requiredKeys);

    expect(result.status).toBe(status);
    for (const text of named) expect(result.output).toContain(text);
    expect(result.output).not.toContain(privateText);
    expect(result.output).not.toContain('agentrail-private-name');
  },
  30_000,
);
