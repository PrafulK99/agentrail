import type {
  CaptureBundle,
  Observation,
} from '@agentrail/readiness-contracts';

import type { CatalogId } from '../../catalog.js';
import type { Check } from '../../domain/outcome.js';
import { document, metadata, object } from '../api-auth/metadata.js';
import { servesMarkdown } from '../foundations/markdown-file-checks.js';
import {
  body,
  mediaType,
  notReached,
  successful,
} from '../foundations/http.js';
import { llmsTxtRead, rootFile } from '../foundations/site-file-checks.js';
import {
  COULDNT_CHECK,
  FAILED,
  NOT_APPLICABLE,
  PASSED,
  entryPage,
  judged,
} from '../outcomes.js';
import { probeRead, requestHeader } from '../site-reads.js';
import { THIN_TEXT_CHARACTERS } from './page-checks.js';
import { pageFacts } from './page-facts.js';
import { scaledWarning } from './scaled.js';

/**
 * Words that tell an agent when to use something ("when to use", "use when",
 * "use this for"). The method does not publish how it recognises when-to-use
 * guidance in llms.txt or /agents.md; this matches the phrase literally and
 * nothing more, which agrees with the method's results on the captured
 * sites.
 */
const WHEN_TO_USE =
  /\bwhen to use\b|\buse when\b|\buse (?:this|these|it|them) (?:when|for|if|whenever)\b/iu;

/**
 * A skill description that says when to use it: a sentence in it opens with
 * "Use" ("Use when …", "Use for …", "Use this skill whenever …"), as every
 * description the method quotes does (readiness.example.com's says it after its first
 * sentence).
 */
const USE_DESCRIPTION = /(?:^|[.!?]\s+)use\b/iu;

/** The first listed skill whose description says when to use it, with its name. */
function skillSayingWhen(
  index: Observation,
): { name: string; description: string } | null {
  const parsed = document(index);
  if (parsed.reason || !object(parsed.value)) return null;
  const skills = parsed.value.skills;
  if (!Array.isArray(skills)) return null;
  for (const skill of skills)
    if (
      object(skill) &&
      typeof skill.description === 'string' &&
      USE_DESCRIPTION.test(skill.description)
    )
      return {
        name: typeof skill.name === 'string' ? skill.name : '',
        description: skill.description,
      };
  return null;
}

/**
 * The method's agent-instruction: when-to-use guidance in llms.txt, a skill
 * in the Agent Skills index whose description says "Use when …", or /agents.md
 * that says when to use the site. /agents.md without such guidance is a
 * warning worth 2 of the method's 3 points; none of them fails.
 */
export const agentInstruction: Check = ({ bundle }) => {
  const llms = llmsTxtRead(bundle);
  if (llms.kind === 'text' && WHEN_TO_USE.test(llms.text))
    return judged('agent-instruction', PASSED, 'instruction.llms', [llms.file]);
  const index = rootFile(bundle, '/.well-known/agent-skills/index.json');
  const skill = index && successful(index) ? skillSayingWhen(index) : null;
  if (index && skill)
    return judged('agent-instruction', PASSED, 'instruction.skill', [index], {
      details: { name: skill.name, description: skill.description },
    });
  const agents = rootFile(bundle, '/agents.md');
  const agentsFile = agents && servesMarkdown(agents) ? agents : null;
  if (agentsFile && WHEN_TO_USE.test(body(agentsFile)))
    return judged('agent-instruction', PASSED, 'instruction.agents_md', [
      agentsFile,
    ]);
  if (agentsFile)
    return judged(
      'agent-instruction',
      scaledWarning('agent-instruction', 2, 3),
      'instruction.agents_md_no_guidance',
      [agentsFile],
    );
  // A file the scan could not read may hold the guidance.
  const unread = [
    llms.kind === 'unread' ? llms : null,
    index ? null : { file: undefined, cause: 'collection.not_observed' },
    agents ? null : { file: undefined, cause: 'collection.not_observed' },
  ].find((u) => u !== null);
  if (unread)
    return judged(
      'agent-instruction',
      COULDNT_CHECK,
      'collection.unreadable',
      unread.file ? [unread.file] : [],
      { details: { cause: unread.cause } },
    );
  return judged(
    'agent-instruction',
    FAILED,
    'instruction.none',
    [llms.file, index, agents].filter((o): o is Observation => !!o),
  );
};

/** The content pages the scan sampled: page reads that are not the entry or a test read. */
function sampledPages(bundle: CaptureBundle): Observation[] {
  const entry = entryPage(bundle);
  return bundle.observations.filter(
    (o) =>
      o.kind === 'http' &&
      o.id !== entry?.id &&
      metadata(o) === null &&
      !notReached(o) &&
      !probeRead(o, bundle) &&
      requestHeader(o, 'accept')?.startsWith('text/html') === true &&
      (successful(o) || [401, 403].includes(o.response.status ?? 0)),
  );
}

/** A 200 page that is a sign-in wall: a password field, or a sign-in title over thin text. */
function loginWall(o: Observation): boolean {
  if (!successful(o) || mediaType(o) !== 'text/html') return false;
  const facts = pageFacts(body(o), o.finalUrl);
  return (
    facts.hasPassword ||
    (/\b(?:log ?in|sign ?in)\b/iu.test(facts.title) &&
      facts.text.length <= THIN_TEXT_CHARACTERS)
  );
}

/**
 * The method's docs-auth-gate, over the content pages the scan sampled: a
 * majority answering 401/403 fails; a minority, or a 200 sign-in wall, is a
 * warning worth 1 of its 2 points; all readable passes; none sampled is not
 * applicable. The method leaves WAF walls to bot-detection; the scan cannot
 * tell a WAF's 403 from a sign-in's, so every 401/403 counts here. "Thin
 * text" is 200 characters or fewer, content-no-js's measure, since the
 * method gives none.
 */
export const docsAuthGate: Check = ({ bundle }) => {
  const pages = sampledPages(bundle);
  if (!pages.length)
    return judged(
      'docs-auth-gate',
      NOT_APPLICABLE,
      'auth_gate.none_sampled',
      [],
    );
  const gated = pages.filter((o) =>
    [401, 403].includes(o.response.status ?? 0),
  );
  const walls = pages.filter(loginWall);
  const details = {
    pages: pages.length,
    gated: gated.length,
    walls: walls.length,
    url: (gated[0] ?? walls[0])?.requestedUrl ?? '',
  };
  if (gated.length * 2 > pages.length)
    return judged('docs-auth-gate', FAILED, 'auth_gate.mostly_gated', gated, {
      details,
    });
  if (gated.length || walls.length)
    return judged(
      'docs-auth-gate',
      scaledWarning('docs-auth-gate', 1, 2),
      'auth_gate.some_gated',
      [...gated, ...walls],
      { details },
    );
  return judged('docs-auth-gate', PASSED, 'auth_gate.public', pages, {
    details,
  });
};

/**
 * Checks the unpublished list (`../unpublished.ts`) names today, now judged
 * from collected evidence; the registry adds them in place of that entry.
 */
export const accessChecks: Partial<Record<CatalogId, Check>> = {
  'agent-instruction': agentInstruction,
  'docs-auth-gate': docsAuthGate,
};
