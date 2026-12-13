import {
  READINESS_SITE_FACTS,
  type ReadinessSiteFact,
  type ReadinessSiteFactAnswer,
  type ReadinessSiteFacts,
} from '@agentrail/readiness-contracts';

/** Site facts with the given answers; every other fact is decided "no". */
export function siteFacts(
  answers: Partial<Record<ReadinessSiteFact, boolean | string>> = {},
): ReadinessSiteFacts {
  const facts = Object.fromEntries(
    READINESS_SITE_FACTS.map((fact): [string, ReadinessSiteFactAnswer] => {
      const answer = answers[fact] ?? false;
      return [
        fact,
        typeof answer === 'string'
          ? { status: 'undecided', cause: answer, agentsRefused: false }
          : {
              status: 'decided',
              answer,
              source: 'model',
              model: 'cloudflare:clef',
              question: `${fact}@1`,
              basis: answer ? 'answered "yes"' : 'answered "no"',
            },
      ];
    }),
  ) as ReadinessSiteFacts['facts'];
  return { version: 1, facts };
}
