import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check, CheckOutcome } from '../../domain/outcome.js';
import { parseDocument } from '../foundations/document-structure.js';
import { FRONTMATTER } from '../foundations/markdown-file-checks.js';
import {
  body,
  mediaType,
  successful,
  unavailable,
} from '../foundations/http.js';
import {
  COULDNT_CHECK,
  FAILED,
  PASSED,
  judged,
  unanswered,
  wellKnownFile,
  warning,
} from '../outcomes.js';
import type { ReasonCode } from '../../remediation/details.js';
import { parseApiCatalog } from './api-catalog.js';
import { parseAuthMd } from './auth-md.js';

/** An auth.md shorter than this is a placeholder, as the method describes it. */
export const AUTH_MD_MINIMUM_CHARACTERS = 200;
/**
 * The walkthrough sections of auth.md (spec v0.6.0): the words that name
 * each heading (a numeric or step prefix, `## 4. Use the API key`, is
 * tolerated: the words are matched anywhere in the heading), and the
 * high-specificity body terms the method lets stand for every section beyond
 * Discover, so spec-engaged files with non-standard headings still credit
 * them.
 */
const AUTH_MD_SECTIONS: readonly [string, RegExp, readonly string[]][] = [
  ['Discover', /discover/i, []],
  [
    'Pick a method',
    /pick|method/i,
    [
      'id-jag',
      'service_auth',
      'login_hint',
      'identity_types_supported',
      'verified_email',
    ],
  ],
  ['Register', /regist/i, ['identity_endpoint', 'register_uri']],
  [
    'Claim',
    /claim/i,
    ['claim_token', 'claim_endpoint', 'user_code', 'verification_uri'],
  ],
  ['Exchange', /exchang/i, ['urn:ietf:params:oauth:grant-type:jwt-bearer']],
  ['Use credential', /\buse\b|access[_ ]token/i, ['Authorization: Bearer']],
  [
    'Errors',
    /error/i,
    ['invalid_claim_token', 'claimed_or_in_flight', 'authorization_pending'],
  ],
  [
    'Revocation',
    /revo/i,
    [
      'secevent+jwt',
      'events_endpoint',
      'revocation_endpoint',
      'logout+jwt',
      'revocation_uri',
    ],
  ],
];
/**
 * The terms of the auth.md specification that tie a page to it: the
 * discovery documents, the agent_auth vocabulary, and each section's body
 * terms (a device flow's user_code and verification_uri counted). A bare
 * `Authorization: Bearer` is any API's, not the specification's.
 */
const AUTH_MD_ANCHORS = [
  ...new Set([
    'agent_auth',
    'identity_endpoint',
    'identity_assertion',
    'service_auth',
    'id-jag',
    'WWW-Authenticate',
    'oauth-protected-resource',
    'oauth-authorization-server',
    'claim_token',
    ...AUTH_MD_SECTIONS.flatMap(([, , terms]) => terms).filter(
      (term) => term !== 'Authorization: Bearer',
    ),
  ]),
];
/** auth.md passes with this many walkthrough sections and a spec anchor. */
export const AUTH_MD_SECTIONS_TARGET = 4;
/**
 * A sentence that says the service does not support agentic registration,
 * the method's honest non-support disclosure (mailer.example: "Mailer does not
 * support agentic registration today."): agent or agentic registration and
 * a negation in the same sentence. Sentences are split with the platform's
 * Intl.Segmenter.
 */
function disclaimsRegistration(text: string): boolean {
  const sentences = new Intl.Segmenter('en', { granularity: 'sentence' });
  return [...sentences.segment(text)].some(
    ({ segment }) =>
      /\bagent(?:ic)?[- ]?registration\b/iu.test(segment) &&
      /\b(?:not|no|never|cannot)\b|n['’]t\b/iu.test(segment),
  );
}

/** The file at a well-known address, or the failed outcome when there is none. */
function wellKnown(
  bundle: CaptureBundle,
  id: CatalogId,
  operation: string,
  path: string,
  none: ReasonCode,
) {
  const file = wellKnownFile(bundle, operation, path);
  if (!file || file.state === 'missing' || (file.response.status ?? 0) === 404)
    return {
      done: judged(
        id,
        FAILED,
        none,
        file ? [file] : [],
        file ? {} : unanswered(bundle, path),
      ),
    } as const;
  const cause = unavailable(file);
  if (cause)
    return {
      done: judged(id, COULDNT_CHECK, 'collection.unreadable', [file], {
        details: { cause },
      }),
    } as const;
  if (!successful(file))
    return {
      done: judged(id, FAILED, none, [file], {
        details: { status: file.response.status ?? 0 },
      }),
    } as const;
  return { file } as const;
}

export const apiCatalogRfc9727: Check = ({ bundle }) => {
  const read = wellKnown(
    bundle,
    'api-catalog-rfc9727',
    'api.catalog',
    '/.well-known/api-catalog',
    'api_catalog.none',
  );
  if ('done' in read) return read.done;
  const parsed = parseApiCatalog(read.file);
  if (parsed.reason)
    return judged(
      'api-catalog-rfc9727',
      FAILED,
      'api_catalog.invalid',
      [read.file],
      {
        details: { reason: parsed.reason },
      },
    );
  const apis = parsed.links.filter((link) => link.relation === 'item').length;
  return judged(
    'api-catalog-rfc9727',
    apis ? PASSED : warning(1),
    apis ? 'api_catalog.lists_apis' : 'api_catalog.no_items',
    [read.file],
    { details: { apis } },
  );
};

function authMd(
  bundle: CaptureBundle,
  id: CatalogId,
): { done: CheckOutcome } | { file: Observation; text: string } {
  const read = wellKnown(
    bundle,
    id,
    'auth.instructions',
    '/auth.md',
    'auth_md.none',
  );
  if ('done' in read) return { done: read.done };
  const text = body(read.file);
  // A page that is a whole HTML document is a site's fallback page, not auth.md.
  if (parseDocument(text, read.file.finalUrl).htmlDocument)
    return { done: judged(id, FAILED, 'auth_md.html', [read.file]) };
  // Frontmatter is the file's metadata, not its walkthrough: the method's
  // leading heading and length are the body's, after it.
  return { file: read.file, text: text.replace(FRONTMATTER, '') };
}

export const authMdExists: Check = ({ bundle }) => {
  const read = authMd(bundle, 'auth-md-exists');
  if ('done' in read) return read.done;
  const { file, text } = read;
  const type = mediaType(file);
  const details = { type, characters: text.length };
  // A body that does not start with a heading is not auth.md.
  if (!/^\s*#\s+\S/.test(text))
    return judged('auth-md-exists', FAILED, 'auth_md.placeholder', [file], {
      details,
    });
  if (type !== 'text/markdown' && type !== 'text/plain')
    return judged('auth-md-exists', FAILED, 'auth_md.not_markdown', [file], {
      details,
    });
  // Served as text/plain, or a short body: partial credit.
  if (type === 'text/plain')
    return judged('auth-md-exists', warning(1), 'auth_md.plain_text', [file], {
      details,
    });
  if (text.trim().length < AUTH_MD_MINIMUM_CHARACTERS)
    return judged('auth-md-exists', warning(1), 'auth_md.short', [file], {
      details,
    });
  return judged('auth-md-exists', PASSED, 'auth_md.published', [file], {
    details,
  });
};

export const authMdStructure: Check = ({ bundle }) => {
  const read = authMd(bundle, 'auth-md-structure');
  if ('done' in read) return read.done;
  const { file, text } = read;
  const { headings } = parseAuthMd(text);
  const sections = AUTH_MD_SECTIONS.filter(
    ([, pattern, terms]) =>
      headings.some((heading) => pattern.test(heading)) ||
      terms.some((term) => text.includes(term)),
  ).map(([name]) => name);
  const anchors = AUTH_MD_ANCHORS.filter((anchor) => text.includes(anchor));
  const details = {
    sections: sections.length,
    found: sections.join(', '),
    anchors: anchors.join(', '),
  };
  if (sections.length >= AUTH_MD_SECTIONS_TARGET && anchors.length)
    return judged('auth-md-structure', PASSED, 'auth_md.structured', [file], {
      details,
    });
  if (anchors.length)
    return judged('auth-md-structure', warning(1), 'auth_md.partial', [file], {
      details,
    });
  // No spec anchors: an honest non-support disclosure earns partial credit;
  // anything else reads as a generic sign-in page.
  if (disclaimsRegistration(text))
    return judged(
      'auth-md-structure',
      warning(1),
      'auth_md.non_support',
      [file],
      {
        details,
      },
    );
  return judged('auth-md-structure', FAILED, 'auth_md.generic', [file], {
    details,
  });
};
