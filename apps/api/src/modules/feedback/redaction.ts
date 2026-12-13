import type { FeedbackRedactionKind } from '@agentrail/contracts';

/**
 * What a credential is replaced with. Eight characters, no longer than the
 * shortest match below, so replacing never makes a field longer than the
 * contract allowed: the database's length checks hold for stored text.
 */
export const REDACTED = '[secret]';

interface Pattern {
  readonly kind: FeedbackRedactionKind;
  readonly pattern: RegExp;
  /** `$1` keeps the match's first group, as with `Bearer ` or `password=`. */
  readonly replacement: string;
}

/**
 * The start of an assignment to a secret-looking name, up to its value. The
 * name starts only where a run of name characters starts: a `\b` would try
 * again after every `.` or `-` in a long run, and a 4,000-character report
 * of `token.token.…` would then hold the process for seconds.
 */
const ASSIGNED_NAME = String.raw`(?<![\w.-])([\w.-]*(?:api[_-]?key|secret|token|password|passwd)[\w.-]*["']?\s*[:=]\s*`;

// Order matters: a JWT sent as a bearer token is reported as a JWT, and the
// bearer pattern then finds only `Bearer [secret]`, which it does not match.
const PATTERNS: readonly Pattern[] = [
  {
    kind: 'private_key',
    // A truncated key, with no END line, is removed to the end of the text.
    pattern:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/gu,
    replacement: REDACTED,
  },
  {
    kind: 'jwt',
    pattern: /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/gu,
    replacement: REDACTED,
  },
  {
    kind: 'bearer_token',
    pattern: /\b(Bearer\s+)[\w.~+/-]{16,}=*/giu,
    replacement: `$1${REDACTED}`,
  },
  {
    kind: 'api_key',
    pattern:
      /\b(?:sk-[\w-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[a-z]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[\w-]{35}|(?:sk|rk)_live_[0-9A-Za-z]{16,}|fbsec_[\w-]{20,})/gu,
    replacement: REDACTED,
  },
  // A name holding one of these words, such as `client_secret` or
  // `AWS_SECRET_ACCESS_KEY`, written as `name=value`, `name: value` or
  // `"name": "value"`, with a value of 8 or more characters. A quoted value is
  // replaced whole, spaces included, so `"password": "correct horse battery
  // staple"` loses all four words; the unquoted form ends at the first space.
  {
    kind: 'assigned_secret',
    pattern: new RegExp(`${ASSIGNED_NAME}")[^"\\n]{8,}(")`, 'giu'),
    replacement: `$1${REDACTED}$2`,
  },
  {
    kind: 'assigned_secret',
    pattern: new RegExp(`${ASSIGNED_NAME}')[^'\\n]{8,}(')`, 'giu'),
    replacement: `$1${REDACTED}$2`,
  },
  {
    kind: 'assigned_secret',
    // An opening quote with no closing one, as in a truncated paste, is
    // still found here.
    pattern: new RegExp(`${ASSIGNED_NAME}["']?)[^\\s"']{8,}`, 'giu'),
    replacement: `$1${REDACTED}`,
  },
];

export interface Redaction {
  readonly text: string;
  readonly kinds: ReadonlySet<FeedbackRedactionKind>;
}

/** Replaces every credential the patterns find. */
export function redact(text: string): Redaction {
  const kinds = new Set<FeedbackRedactionKind>();
  let redacted = text;
  for (const { kind, pattern, replacement } of PATTERNS) {
    const next = redacted.replace(pattern, replacement);
    // The replacement always differs from what it replaces, so a change
    // means the pattern matched.
    if (next !== redacted) kinds.add(kind);
    redacted = next;
  }
  return { text: redacted, kinds };
}
