// Fails when a file git tracks or would add (untracked, not ignored) carries
// a detail of the private product Core is published from: a private
// requirement ID, the hosted product's internal names and paths, an affectUI
// Pro marker, an internal test account, or a link to a document that is not
// in this repository. A finding names the file, the line and the rule, never
// the matched text.
//
//   node scripts/check-public-hygiene.mjs
//
// Each pattern is written so its own source does not match it (a group or a
// character class splits the literal), so this file needs no exemption.
import { workingTreeTextFiles } from './verify-notice.mts';

export const RULES = [
  {
    // Cipher, hash and standards names share the shape and are public; every
    // other prefix of that shape is a private requirement ID.
    name: 'private requirement ID',
    pattern:
      /\b(?!(?:SHA|AES|RSA|OAEP|IEEE|RFC|ISO|UTF|HTTP|TLS|ECMA|CVE|CWE|GHSA)-)[A-Z]{2,6}-\d{3}\b/u,
  },
  {
    name: 'hosted-engine wording',
    pattern: /\bhosted (?:journey |ML )?engine\b|as the hosted[ ]engine does/iu,
  },
  { name: 'dated production note', pattern: /\bin production 20\d\d\b/iu },
  {
    name: 'private Cloud path',
    pattern: /\bcloud\/(?:packages|apps|fixtures)\//u,
  },
  {
    name: 'affectUI Pro marker',
    pattern: /AFFECTUI_(?:TOKEN)|@(?:affectui)\b|-(?:-aui-)/iu,
  },
  {
    name: 'internal test account',
    pattern: /\bagentrail-(?:local|prod)\+|01a1(?:bd60)/u,
  },
  {
    name: 'link to a private document',
    pattern: /\bdocs\/(?:features|architecture|product|engineering|setup)\//u,
  },
];

export function findHygieneProblems(path, text) {
  return text
    .split('\n')
    .flatMap((line, index) =>
      RULES.filter(({ pattern }) => pattern.test(line)).map(
        ({ name }) => `${path}:${String(index + 1)}: ${name}`,
      ),
    );
}

if (import.meta.main) {
  const problems = [];
  for (const { path, text } of workingTreeTextFiles())
    problems.push(...findHygieneProblems(path, text));
  for (const problem of problems) console.error(problem);
  if (problems.length > 0) {
    console.error(
      `${String(problems.length)} private details in the public tree.`,
    );
    process.exitCode = 1;
  } else {
    console.log('No private details in the public tree.');
  }
}
