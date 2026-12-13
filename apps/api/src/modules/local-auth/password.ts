import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Passwords are hashed with Argon2id from Node's own `crypto.argon2` (Node
 * 24.7+, the only runtime the API ships on), so no native package has to
 * build on Linux x64, Linux ARM64 or macOS. The parameters are OWASP's first
 * Argon2id choice: 19 MiB of memory, two passes, one lane.
 *
 * Stored as a PHC string (`$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`),
 * so a later change of parameters still verifies every existing hash.
 */
const ALGORITHM = 'argon2id';
const VERSION = 19;
const MEMORY_KIB = 19_456;
const PASSES = 2;
const PARALLELISM = 1;
const SALT_BYTES = 16;
const TAG_BYTES = 32;

const PHC_PATTERN =
  /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,3}),p=(\d{1,3})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/u;

/** A stored hash that is not an Argon2id PHC string this module wrote. */
export class MalformedPasswordHashError extends Error {
  override readonly name = 'MalformedPasswordHashError';
  constructor() {
    super('A stored password hash is not an Argon2id PHC string');
  }
}

function derive(
  password: string,
  salt: Buffer,
  parameters: { memory: number; passes: number; parallelism: number },
  tagLength: number,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2(
      ALGORITHM,
      {
        message: Buffer.from(password, 'utf8'),
        nonce: salt,
        parallelism: parameters.parallelism,
        tagLength,
        memory: parameters.memory,
        passes: parameters.passes,
      },
      (error, derived) => {
        if (error) reject(error);
        else resolve(derived);
      },
    );
  });
}

const unpadded = (bytes: Buffer) =>
  bytes.toString('base64').replace(/=+$/u, '');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const tag = await derive(
    password,
    salt,
    { memory: MEMORY_KIB, passes: PASSES, parallelism: PARALLELISM },
    TAG_BYTES,
  );
  return `$${ALGORITHM}$v=${VERSION}$m=${MEMORY_KIB},t=${PASSES},p=${PARALLELISM}$${unpadded(salt)}$${unpadded(tag)}`;
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  const match = PHC_PATTERN.exec(stored);
  const [, memory, passes, parallelism, salt, tag] = match ?? [];
  if (
    memory === undefined ||
    passes === undefined ||
    parallelism === undefined ||
    salt === undefined ||
    tag === undefined
  ) {
    throw new MalformedPasswordHashError();
  }
  const expected = Buffer.from(tag, 'base64');
  const actual = await derive(
    password,
    Buffer.from(salt, 'base64'),
    {
      memory: Number(memory),
      passes: Number(passes),
      parallelism: Number(parallelism),
    },
    expected.length,
  );
  return timingSafeEqual(actual, expected);
}

/**
 * A hash to verify against when no account matches the email, so a login
 * for an unknown address takes as long as one for a known address.
 */
let decoyHash: Promise<string> | undefined;
export function decoyPasswordHash(): Promise<string> {
  decoyHash ??= hashPassword(randomBytes(32).toString('hex'));
  return decoyHash;
}
