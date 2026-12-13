/**
 * Synthetic vectors for the x-agentrail-cli header and the session it
 * names, calculated independently with SHA-256 and HMAC-SHA256
 * (`sdk-contract.test.ts` works each hash out again). Every CLI SDK writes
 * `header.value` for `header.reads`; every reader reads `header.value` and
 * `later.value` as `header.reads`, and each of `unread` as nothing.
 */
const READS = {
  sdkVersion: '0.3.0',
  cli: 'acme',
  cliVersion: '2.3.1',
  run: '0193f2c4-7a1b-7c3d-8e4f-0123456789ab',
  sequence: 3,
  session: '5f2c09d1aa0b4c3e9d8f7e6d5c4b3a29',
  sessionFrom: 'agent',
  mode: 'agent',
  agent: 'claude-code',
  agentVersion: '2.1.325',
  evidence: ['AI_AGENT', 'CLAUDECODE'],
  command: 'deploy create',
} as const;

const VALUE =
  'v=1, sdk="0.3.0", cli="acme", cliv="2.3.1", run="0193f2c4-7a1b-7c3d-8e4f-0123456789ab", seq=3, ' +
  'ses="5f2c09d1aa0b4c3e9d8f7e6d5c4b3a29", sesfrom=agent, mode=agent, agent="claude-code", ' +
  'agentv="2.1.325", ev=("AI_AGENT" "CLAUDECODE"), cmd="deploy create"';

/** The smallest header a CLI SDK writes: no version, agent, evidence or command. */
const MINIMAL =
  'v=1, sdk="0.3.0", cli="acme", run="0193f2c4-7a1b-7c3d-8e4f-0123456789ab", seq=1, ' +
  'ses="5f2c09d1aa0b4c3e9d8f7e6d5c4b3a29", sesfrom=local, mode=interactive';

export const CLI_HEADER_VECTORS = {
  header: { value: VALUE, reads: READS },
  /**
   * A later version, with members this one does not know, of every RFC 9651
   * type (an Inner List, a Boolean, a Date, a Display String, a Decimal, a
   * Byte Sequence, Parameters): read for the ones it does.
   */
  later: {
    value: `${VALUE.replace('v=1', 'v=2')}, flags=("json");n=1, future=?1, at=@1659578233, note=%"caf%c3%a9", ratio=0.5, raw=:AQID:`,
    reads: READS,
  },
  unread: [
    '',
    'not a dictionary',
    MINIMAL.replace('v=1', 'v=0'),
    MINIMAL.replace(/, ses="[0-9a-f]+"/u, ''),
    MINIMAL.replace(/ses="[0-9a-f]+"/u, 'ses="CLAUDE_CODE_SESSION_ID=abc"'),
    MINIMAL.replace('mode=interactive', 'mode=robot'),
    MINIMAL.replace('sesfrom=local', 'sesfrom="local"'),
    MINIMAL.replace('seq=1', 'seq=0'),
    `${MINIMAL}, ev="AI_AGENT"`,
    `${MINIMAL}, ev=(1 2)`,
    `${MINIMAL}, cmd=deploy`,
    // Two header lines, as a server joins them into one value.
    `${MINIMAL}, ${MINIMAL}`,
    // Every String holds at least one character: a CLI's root command sends no cmd.
    `${MINIMAL}, cmd=""`,
    `${MINIMAL}, cliv=""`,
    // A run is a lowercase UUID, an agent a lowercase id, evidence a variable's name.
    MINIMAL.replace(
      '0193f2c4-7a1b-7c3d-8e4f-0123456789ab',
      '0193F2C4-7A1B-7C3D-8E4F-0123456789AB',
    ),
    `${MINIMAL}, agent="Claude Code"`,
    `${MINIMAL}, ev=("1_NOT_A_NAME")`,
    `${MINIMAL}, cmd="${'x'.repeat(129)}"`,
  ],
  /** `ses`: SHA-256 over where the session came from, scoped by the CLI. */
  sessionKeys: [
    {
      scope: 'acme',
      from: 'agent',
      source: 'CLAUDE_CODE_SESSION_ID=3f1c9a52-0d4e-4c55-9f7a-2b8e6d1c0a77',
      key: '5b02649063662e9ac7a5c645ef8d900e',
    },
    {
      scope: 'acme',
      from: 'ci',
      source: 'github-actions:https://github.com/acme/app/42/1',
      key: '8ae62ffda4ed2d26ab8609604a43bee8',
    },
    {
      scope: 'acme',
      from: 'local',
      source: '0193f2c4-7a1b-7c3d-8e4f-0123456789ab',
      key: 'ecb1b0aa83071b5602c8a32cb602b1f8',
    },
  ],
  /** The file a local session is kept in, for a person (no agent) and for Gemini CLI. */
  sessionFiles: [
    { scope: 'acme', agent: null, file: 'cli-session-db9eb2ca502cc51f.json' },
    {
      scope: 'acme',
      agent: 'gemini-cli',
      file: 'cli-session-d5065224407b69af.json',
    },
  ],
  /** What a server SDK or the edge sends for `ses`: its keyed hash with the workspace's key. */
  keyedSession: {
    hashKey: 'synthetic-workspace-key-for-cli-tests',
    session: '5f2c09d1aa0b4c3e9d8f7e6d5c4b3a29',
    hash: '200b6a880fd6ceacef025168797de2cd',
  },
} as const;
