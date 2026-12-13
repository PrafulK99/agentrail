import type {
  agentReadinessScanDetailSchema,
  agentReadinessScanPageSchema,
  agentReadinessSettingsSchema,
} from '@agentrail/contracts';
import type { z } from 'zod';
import { daysAgo, domain, hoursAgo, ids, pageOf, sampleId } from './company.js';

type ScanPage = z.infer<typeof agentReadinessScanPageSchema>;
type Scan = ScanPage['items'][number];

const websiteUrl = `https://${domain}`;
const documentation = {
  id: sampleId(180),
  kind: 'docs',
  url: `https://docs.${domain}`,
} as const;

export function readinessSettings(): z.infer<
  typeof agentReadinessSettingsSchema
> {
  return { enabled: true, intervalDays: 7, websiteUrl, urls: [documentation] };
}

function scans(now: Date): (Scan & { score: number; grade: 'B' | 'C' })[] {
  return [
    { id: ids.scan, score: 83, grade: 'B', day: 1 },
    { id: sampleId(181), score: 77, grade: 'C', day: 8 },
    { id: sampleId(182), score: 72, grade: 'C', day: 15 },
  ].map(({ id, score, grade, day }) => ({
    id,
    score,
    grade: grade === 'B' ? 'B' : 'C',
    state: 'ended',
    ending: 'finished',
    endingCause: null,
    trigger: 'scheduled',
    coverage: 'done',
    surfaces: [
      { id: 'website', kind: 'website', url: websiteUrl },
      documentation,
    ],
    createdAt: hoursAgo(now, day * 24 + 1),
    claimedAt: hoursAgo(now, day * 24 + 0.9),
    endedAt: daysAgo(now, day),
  }));
}

export function readinessScans(
  now: Date,
  page: number,
  pageSize: number,
): ScanPage {
  return pageOf(scans(now), page, pageSize);
}

export function readinessScan(
  now: Date,
  id: string,
): z.infer<typeof agentReadinessScanDetailSchema> | undefined {
  const scan = scans(now).find((row) => row.id === id);
  if (!scan) return undefined;
  return {
    scan,
    result: {
      method: 3,
      scanKind: 'website',
      score: scan.score,
      grade: scan.grade,
      summary:
        'Agents can reach the site and reference docs. The quickstart needs a clearer GitHub permissions step.',
      layers: [
        { id: 'discovery', weight: 30, score: 100, earned: 30, possible: 30 },
        { id: 'access', weight: 30, score: 90, earned: 27, possible: 30 },
        { id: 'usability', weight: 40, score: 65, earned: 26, possible: 40 },
      ],
      checks: [
        {
          id: 'repository-quickstart',
          name: 'Repository setup instructions',
          layer: 'usability',
          tier: 'recommended',
          label: null,
          bonus: false,
          whatWeChecked:
            'Whether setup explains which GitHub permissions are needed.',
          status: 'warning',
          earned: 2,
          points: 5,
          fixGain: 3,
          detail:
            'The quickstart links to GitHub but skips the repository selection screen.',
          fix: [
            {
              steps:
                'Show how to grant the installation access to a private repository.',
              reference: documentation.url,
              caveat:
                'The installation needs explicit access to each private repository.',
            },
          ],
          findingIds: [],
        },
      ],
      otherChecks: [],
      findings: [],
      pageCoverage: {
        captured: 19,
        found: 19,
        complete: 17,
        incomplete: 2,
        rendered: 7,
      },
    },
  };
}
