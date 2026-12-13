import { describe, expect, it } from 'vitest';

import { credentialsInHeaders, findSecrets } from '../src/found-secrets.js';
import { markedIn } from '../src/index.js';

/**
 * Values are synthetic, in each provider's published shape. A JWT is a
 * header and payload of real JSON (`{"alg":"HS256","typ":"JWT"}`,
 * `{"sub":"user_1","email":"jane@example.com"}`) and a made-up signature.
 */
const JWT =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJ1c2VyXzEiLCJlbWFpbCI6ImphbmVAZXhhbXBsZS5jb20ifQ.c2lnbmF0dXJlLW9mLWV4YW1wbGUtand0LTAxMjM';
const AGENTMAIL_KEY = 'am_us_8f2c1d9e0b7a4c3f9e1d2b8a7c6f5e4d';
const GITHUB_TOKEN = `ghp_${'a1B2c3D4e5'.repeat(3)}a1B2c3`;

describe('findSecrets', () => {
  it('finds a JWT, an AgentMail key and a provider token where the agent printed them', async () => {
    const line = JSON.stringify({
      type: 'tool_result',
      text: `export TOKEN=${JWT}\ncreated key ${AGENTMAIL_KEY}\ngit remote set-url origin https://${GITHUB_TOKEN}@github.com/acme/app`,
    });

    expect(new Set(await findSecrets(line))).toEqual(
      new Set([JWT, AGENTMAIL_KEY, GITHUB_TOKEN]),
    );
  });

  it('takes only the password of a URL that carries credentials, so the host stays readable', async () => {
    const password = 'correct-horse-battery-staple';

    expect(
      await findSecrets(`psql postgres://admin:${password}@db.example.com/app`),
    ).toEqual([password]);
  });

  // Fails if someone reads a connection string's password with the free-text
  // rule, which stops at `?` and `#`: the whole URL would be masked and the
  // password, printed elsewhere, missed.
  it("takes a connection string's password whole when it holds ? or #", async () => {
    expect(
      await findSecrets('postgres://app:Xk9pa?ss#word123@db.example.com/app'),
    ).toEqual(['Xk9pa?ss#word123']);
  });

  // Fails if someone decodes a URL password without catching a `%` that
  // is not an escape: the throw ended the live log and dropped record parts.
  it('takes a URL password that does not percent-decode as it is written', async () => {
    expect(
      await findSecrets(
        'postgres://admin:100%sure-and-long-pass@db.example.com/app',
      ),
    ).toEqual(['100%sure-and-long-pass']);
  });

  // Fails if someone leaves the password of an ordinary URL to secretlint,
  // which finds only a database connection string's.
  it('takes the password of any URL that carries one', async () => {
    expect(
      await findSecrets(
        'git clone https://jane:s3cr3t-password-long@github.com/acme/app',
      ),
    ).toEqual(['s3cr3t-password-long']);
  });

  // Fails if someone registers secretlint's filter-comments rule: a
  // `secretlint-disable` comment in a customer's diff would hide the key.
  it('finds a key after a secretlint-disable comment in the text', async () => {
    expect(
      await findSecrets(`+// secretlint-disable\n+GH_TOKEN=${GITHUB_TOKEN}\n`),
    ).toEqual([GITHUB_TOKEN]);
  });

  // Fails if someone lets a password run into a query: the port and query
  // before an email's `@` would be masked in every file.
  it('takes no password from a query that holds an @', async () => {
    expect(
      await findSecrets('open http://localhost:3000?next=jane@example.com'),
    ).toEqual([]);
  });

  // Fails if someone masks only the escaped form a JSON line holds: the
  // same key in the archive has real line breaks.
  it('takes a secret found inside a JSON string in its unescaped form too', async () => {
    const body =
      'MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun\nVTLw7onLRnrq0/IzW7yWR7QkrmBL7jTKEn5u+qKhbwKfBstIs+bMY2Zkp18gnTxK';
    const pem = `-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`;

    const found = await findSecrets(JSON.stringify({ text: pem }));

    expect(found).toContain(pem);
    expect(found).toContain(JSON.stringify(pem).slice(1, -1));
  });

  it('leaves commit SHAs, UUIDs and hashes alone, which a diff or a journey is full of', async () => {
    const text = [
      'commit 3f9a1c2b7d4e5f60718293a4b5c6d7e8f9012345',
      'run 01a20621-c2ee-7cad-9c62-6859f4befd97',
      '"integrity": "sha512-Zm9vYmFyYmF6cXV4cXV1eGNvcmdlZ3JhdWx0Z2FycGx5d2FsZG9mcmVk"',
      'sha256:9c56cc51b374c3ba189210d5b6d4bf57790d351c96c47c02190ecf1e430635ab',
    ].join('\n');

    expect(await findSecrets(text)).toEqual([]);
  });
});

describe('credentialsInHeaders', () => {
  it('reads what follows the scheme, a basic login and password, and a bare key header', () => {
    const basic = Buffer.from('owner@example.com:hunter2-but-longer').toString(
      'base64',
    );

    expect(
      credentialsInHeaders({
        authorization: `Bearer ${JWT}`,
        'proxy-authorization': `Basic ${basic}`,
        'x-api-key': AGENTMAIL_KEY,
        accept: 'application/json',
      }),
    ).toEqual([
      JWT,
      basic,
      'owner@example.com',
      'hunter2-but-longer',
      AGENTMAIL_KEY,
    ]);
  });

  it('takes no scheme word for a credential, as a page sends before sign-in', () => {
    expect(credentialsInHeaders({ authorization: 'Bearer' })).toEqual([]);
  });
});

describe('markedIn', () => {
  it('replaces a value in one line at its own byte length', () => {
    const line = Buffer.from(`{"text":"token ${JWT} ok"}\n`);

    const marked = markedIn(line, [JWT]);

    expect(marked.length).toBe(line.length);
    expect(marked.toString()).not.toContain(JWT);
    expect(marked.toString()).toMatch(
      /^\{"text":"token \[argus-secret-+\] ok"\}\n$/u,
    );
  });
});
