import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Whether a host is one of the product's, as the recording proxy reads it
 * (`images/base/network-proxy/site_hosts.py`), against the rows the shared
 * TypeScript rule (`isProductHost` in @agentrail/contracts) is held to:
 * agentrail/packages/contracts/test/fixtures/product-hosts.json. One fixture, read by
 * both sides, so the two rules cannot drift apart unnoticed.
 */

const PACKAGE_ROOT = resolve(import.meta.dirname, '..');
const SCRIPT = resolve(PACKAGE_ROOT, 'images/base/network-proxy/site_hosts.py');
const ROWS = JSON.parse(
  readFileSync(
    resolve(
      PACKAGE_ROOT,
      '../../packages/contracts/test/fixtures/product-hosts.json',
    ),
    'utf8',
  ),
) as {
  host: string;
  entry: string;
  expected: boolean;
  /** Where the proxy refuses on purpose: a non-ASCII host (site_hosts.py). */
  proxyExpected?: boolean;
}[];

function asked(rows: readonly Record<string, unknown>[]): unknown[] {
  const run = spawnSync('python3', ['-B', '-I', SCRIPT], {
    input: rows.map((row) => JSON.stringify(row)).join('\n'),
    encoding: 'utf8',
  });
  expect(run.stderr).toBe('');
  expect(run.status).toBe(0);
  return run.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as unknown);
}

describe('a product host, as the proxy reads it', () => {
  // Fails if someone matches only exact hosts again (a `*.` entry the
  // discovery recorder passes would leave the product's sub-domains
  // unrecorded), compares a host in its case, keeps its port or trailing
  // dot, reads a backslash address as urlsplit does, or converts a Unicode
  // name with Python's IDNA 2003 codec (`straße.test` as strasse.test): each row
  // the TypeScript rule passes, the proxy must too, or refuse.
  it('answers every shared row as the TypeScript rule does', () => {
    const answers = asked(ROWS.map(({ host, entry }) => ({ host, entry })));
    expect(
      ROWS.map((row, index) => ({ ...row, answer: answers[index] })),
    ).toEqual(
      ROWS.map((row) => ({
        ...row,
        answer: row.proxyExpected ?? row.expected,
      })),
    );
  });
});

describe('the key swap, by TLS server name', () => {
  // Fails if someone parses the key's hosts again here: urlsplit reads the
  // host fact `api.acme.test\@attacker.test` as attacker.test, and the test key
  // would go to that server. The API reads each host once (`keySwapHosts`);
  // the proxy compares the server name with them exactly.
  it('never swaps the key in for a server a host fact only seems to name', () => {
    expect(
      asked([
        { sni: 'attacker.test', keyHosts: ['api.acme.test\\@attacker.test'] },
        { sni: 'API.acme.test.', keyHosts: ['api.acme.test'] },
        { sni: null, keyHosts: ['api.acme.test'] },
      ]),
    ).toEqual([false, true, false]);
  });
});

describe('the Self-Test header, by TLS server name', () => {
  const productHosts = ['app.acme.test', '*.acme-api.test', '*'];
  const ask = (
    selfTestSni: string | null,
    authorities: readonly string[],
    hosts: readonly string[] = productHosts,
  ) => ({ selfTestSni, authorities, productHosts: hosts });

  // Fails if someone lets a `*` or `*.` entry count, so the token reaches a
  // server the run was not pointed at; or reads the server name alone, so a
  // request for another site over the product's connection carries it.
  it('goes only to a product host named exactly, asked for by that same name', () => {
    expect(
      asked([
        ask('app.acme.test', ['app.acme.test']),
        ask('APP.acme.test.', ['App.Acme.test:443', 'app.acme.test']),
        ask('eu.acme-api.test', ['eu.acme-api.test']),
        ask('elsewhere.example.com', ['elsewhere.example.com']),
        ask('app.acme.test.attacker.invalid', [
          'app.acme.test.attacker.invalid',
        ]),
        ask(null, ['app.acme.test']),
        ask('app.acme.test', []),
        ask('app.acme.test', ['attacker.test']),
        ask('app.acme.test', ['app.acme.test', 'attacker.test']),
      ]),
    ).toEqual([true, true, false, false, false, false, false, false, false]);
  });

  // Fails if someone decides by the connection the agent opened alone again,
  // before a `route` rule sends the request to another origin: a preview
  // deployment off the product's hosts, or plain HTTP, would be sent the
  // token.
  it('follows a routed request to its new origin, never past the product hosts', () => {
    const routed = (routeTo: string) => ({
      ...ask('app.acme.test', ['app.acme.test']),
      routeTo,
    });
    expect(
      asked([
        ask('app.acme.test', ['app.acme.test']),
        routed('https://acme-git-fix.vercel-app.test'),
        routed('http://app.acme.test'),
        routed('https://app.acme.test:8443'),
        routed('https://eu.acme-api.test'),
      ]),
    ).toEqual([true, false, false, true, false]);
  });
});
