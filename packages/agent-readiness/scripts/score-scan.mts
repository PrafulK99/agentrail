// Scores one scan folder left by `scan-once` (input/scan.json,
// output/observations.jsonl, output/coverage.json) and prints the score, each
// layer and every check's result. A local tool: the API scores deployed scans.
//
//   pnpm score <scan folder> [site-facts.json] [lookups.json] [check-answers.json]
//   (run from this package's directory)
//
// The site facts the API decides with a model are read from the given file
// (one written by the scoring job, or by hand). Without one, the facts code
// decides are used and the model's facts are undecided, so the checks that
// need them are couldn't-check. Likewise the outside lookups: without a
// lookups.json, every source is failed and its checks are couldn't-check.
// And the answers some checks are judged by: without a check-answers.json
// those checks are couldn't-check.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  agentReadinessObservationSchema,
  readinessCheckAnswersSchema,
  readinessLookupsSchema,
  readinessSiteFactsSchema,
} from '@agentrail/readiness-contracts';
import {
  captureBundleFromEvidence,
  catalogById,
  decideSiteFacts,
  gradeOf,
  scoreScan,
  siteEvidence,
  unansweredLookups,
} from '../src/index.js';

const [folder, factsPath, lookupsPath, answersPath] = process.argv.slice(2);
if (!folder) {
  process.stderr.write(
    'usage: score <scan folder> [site-facts.json] [lookups.json] [check-answers.json]\n',
  );
  process.exit(2);
}
const coveragePath = join(folder, 'output', 'coverage.json');
const bundle = captureBundleFromEvidence({
  scan: readFileSync(join(folder, 'input', 'scan.json'), 'utf8'),
  observations: readFileSync(
    join(folder, 'output', 'observations.jsonl'),
    'utf8',
  )
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => agentReadinessObservationSchema.parse(JSON.parse(line))),
  coverage: existsSync(coveragePath)
    ? readFileSync(coveragePath, 'utf8')
    : null,
});
const siteFacts = factsPath
  ? readinessSiteFactsSchema.parse(JSON.parse(readFileSync(factsPath, 'utf8')))
  : decideSiteFacts(siteEvidence(bundle), {});
const site = siteEvidence(bundle).site;
const lookups = lookupsPath
  ? readinessLookupsSchema.parse(JSON.parse(readFileSync(lookupsPath, 'utf8')))
  : unansweredLookups(
      { domain: site, brand: site },
      'not looked up: no lookups.json was given',
    );
const checkAnswers = answersPath
  ? readinessCheckAnswersSchema.parse(
      JSON.parse(readFileSync(answersPath, 'utf8')),
    )
  : null;
const result = scoreScan({ bundle, siteFacts, lookups, checkAnswers });
const lines = [
  result.score === null
    ? `no score: ${String(result.unscored)}`
    : `score ${String(result.score)} ${gradeOf(result.score)} (${result.scanKind})`,
  ...result.layers.map(
    (l) =>
      `  ${l.id.padEnd(10)} ${l.possible ? `${String(l.earned)}/${String(l.possible)}` : 'N/A'}`,
  ),
];
for (const check of result.checks)
  if (check.reasonCode !== 'collection.not_observed')
    lines.push(
      `  ${check.id.padEnd(32)} ${check.status.padEnd(15)} ${String(check.earned)}/${String(check.points)}${catalogById.get(check.id)?.bonus ? ' bonus' : ''}  ${check.reasonCode} ${JSON.stringify(check.details)}${check.fixGain ? `  +${String(check.fixGain)} if fixed` : ''}`,
    );
lines.push(
  `  site facts: ${Object.entries(siteFacts.facts)
    .map(([fact, a]) =>
      a.status === 'decided'
        ? `${fact}=${a.answer ? 'yes' : 'no'}`
        : `${fact}=?`,
    )
    .join(' ')}`,
);
process.stdout.write(lines.join('\n') + '\n');
