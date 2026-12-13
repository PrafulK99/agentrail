import { readFileSync } from 'node:fs';

import {
  BRAND_ATTEMPT_RESULTS,
  checkAttemptReport,
  jobReportSchema,
} from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import {
  createJobKind,
  jobReportProblem,
} from '../../../src/modules/brand-vaults/attempts/job-task.js';
import type { AttemptRow } from '../../../src/modules/brand-vaults/attempts/attempt-repository.js';

/**
 * Two real job attempts on Agentrail's web app (D7's checkpoint 4), each
 * reported done with its outcome on a page snapshot, and both once ended as
 * ours by the API. A web-app outcome may cite the browser's own showing of
 * a product page (decided 2026-11-21), never the agent's own words: the first
 * cites the browser's snapshot and is taken as it is; the second cites a
 * shell that printed the saved snapshot file, so the sandbox's check refuses
 * it, says what to cite, and takes it once it cites the browser's result.
 */

const fixture = (folder: string, name: string) =>
  readFileSync(
    new URL(
      `../../fixtures/brand-discovery/job-records/${folder}/${name}`,
      import.meta.url,
    ),
    'utf8',
  );

// The job kind as it checks a web-app row: its literal fields and the
// files an outcome may cite, exactly as it hands them to the sandbox.
const jobKind = createJobKind({
  company: () => Promise.reject(new Error('not read')),
  snapshot: () => Promise.reject(new Error('not read')),
  access: () => Promise.reject(new Error('not read')),
  words: () => Promise.reject(new Error('not read')),
  sources: () => Promise.reject(new Error('not read')),
  signIn: () => Promise.reject(new Error('not read')),
  mail: false,
});
const outcomeFiles = jobKind.outcomeFilesOf?.({
  surface: 'web_app',
} as AttemptRow);

const recordOf = (folder: string) => {
  const stored = JSON.parse(fixture(folder, 'report.json')) as {
    agentStartedAt: string;
    agentEndedAt: string;
    agent: unknown;
  };
  return {
    report: jobReportSchema.parse(stored.agent),
    record: {
      stream: fixture(folder, 'stream.jsonl'),
      network: '',
      pages: fixture(folder, 'browser-pages.jsonl'),
      cdp: '',
      agentStartedAt: stored.agentStartedAt,
      agentEndedAt: stored.agentEndedAt,
      productHosts: ['app-dev.useagentrail.test', '*.useagentrail.test'],
      literalFields: jobKind.literalFields,
      ...(outcomeFiles === undefined ? {} : { outcomeFiles }),
    },
  };
};

describe('real web-app job reports whose outcome is a page snapshot', () => {
  // Fails if someone drops browser_result from the web app's outcome files
  // or from the shared check: this real result would be refused, and was
  // once ended as ours.
  it("takes the browser's own snapshot as the outcome", () => {
    const { report, record } = recordOf('agentrail-analyze-real-agent-traffic');
    expect(report.outcome?.event).toEqual({ file: 'stream', seq: 20 });
    expect(checkAttemptReport(report, record, BRAND_ATTEMPT_RESULTS)).toEqual({
      ok: true,
    });
  });

  // Fails if someone takes any stream line as the browser's result: this
  // one is a shell printing the saved snapshot file, the agent's own doing.
  it('refuses a shell that printed the snapshot, saying what to cite', () => {
    const { report, record } = recordOf('agentrail-explore-real-agent-traffic');
    expect(checkAttemptReport(report, record, BRAND_ATTEMPT_RESULTS)).toEqual({
      ok: false,
      problems: [
        "outcome.event cites stream line 21, but on this surface an outcome is the product's answer, never your own words: cite a network line (a request it accepted), or a pages line (a page it showed), or the browser's own showing of the page in the stream (a snapshot, navigate, navigate-back, click, hover, new-tab-on-a-URL, or wait-for-text result: not failed, with its Page URL on the product's hosts and no error status)",
      ],
    });
  });

  // Fails if someone refuses the browser's result too: the agent could
  // then never correct the report. Line 17 is the result of its click.
  it("takes the same report once its outcome cites the browser's result", () => {
    const { report, record } = recordOf('agentrail-explore-real-agent-traffic');
    const corrected = {
      ...report,
      outcome: report.outcome && {
        ...report.outcome,
        event: { file: 'stream' as const, seq: 17 },
      },
    };
    expect(
      checkAttemptReport(corrected, record, BRAND_ATTEMPT_RESULTS),
    ).toEqual({
      ok: true,
    });
  });
});

describe('a real job report whose steps are not in the order taken', () => {
  const stored = JSON.parse(
    fixture('jobboard-mcp-out-of-order', 'report.json'),
  ) as { agentStartedAt: string; agentEndedAt: string; agent: unknown };
  const report = jobReportSchema.parse(stored.agent);
  const record = {
    stream: fixture('jobboard-mcp-out-of-order', 'stream.jsonl'),
    network: '',
    pages: '',
    cdp: '',
    agentStartedAt: stored.agentStartedAt,
    agentEndedAt: stored.agentEndedAt,
    productHosts: ['jobboard.test', '*.jobboard.test'],
    literalFields: jobKind.literalFields,
    ...(jobKind.stepsInOrder === undefined
      ? {}
      : { stepsInOrder: jobKind.stepsInOrder }),
  };

  // Fails if someone takes the order rule out of the shared check, or the
  // job kind stops handing it to the sandbox: the agent was told its report
  // was taken, and the API then ended the attempt as ours (checkpoint 5).
  it('refuses it in the sandbox, saying to reorder', () => {
    expect(checkAttemptReport(report, record, BRAND_ATTEMPT_RESULTS)).toEqual({
      ok: false,
      problems: [
        'step 2 cites stream line 3, before line 8 that an earlier step cites: list the steps in the order you took them',
      ],
    });
  });

  // Fails if someone makes the rule refuse a report the agent reordered:
  // it could never correct its report.
  it('takes the same steps once listed in the order taken', () => {
    const reordered = { ...report, steps: [...report.steps].reverse() };
    expect(
      checkAttemptReport(reordered, record, BRAND_ATTEMPT_RESULTS),
    ).toEqual({ ok: true });
  });
});

describe('a real web-app job report whose path carries a query', () => {
  // Agentrail dev's "explore real traffic" (checkpoint 5, 2026-11-21,
  // attempt 01a1ff03): the agent cites /analytics?view=agent-tools, the
  // page the browser opened at that address (page log lines 14 and 16).
  // Fails if someone compares the found path's query against the page's
  // pathname again: the result would be refused, and was once ended as
  // ours.
  it('takes a path the browser opened, its query included', () => {
    const report = jobReportSchema.parse(
      (
        JSON.parse(
          fixture('agentrail-explore-real-traffic-query', 'report.json'),
        ) as { agent: unknown }
      ).agent,
    );
    expect(
      jobReportProblem('web_app', report, {
        pages: fixture(
          'agentrail-explore-real-traffic-query',
          'browser-pages.jsonl',
        ),
        productHosts: ['app-dev.useagentrail.test', '*.useagentrail.test'],
      }),
    ).toBeNull();
  });

  // Fails if someone builds the URL unguarded: a path no URL can be made of
  // would throw inside the report's transaction and leave the attempt open,
  // never ended.
  it('refuses a path no URL can be made of, without throwing', () => {
    const report = jobReportSchema.parse(
      (
        JSON.parse(
          fixture('agentrail-explore-real-traffic-query', 'report.json'),
        ) as { agent: unknown }
      ).agent,
    );
    const broken = {
      ...report,
      steps: report.steps.map((step) =>
        step.found?.kind === 'browser'
          ? { ...step, found: { ...step.found, path: 'http://[bad' } }
          : step,
      ),
    };
    expect(
      jobReportProblem('web_app', broken, {
        pages: fixture(
          'agentrail-explore-real-traffic-query',
          'browser-pages.jsonl',
        ),
        productHosts: ['app-dev.useagentrail.test'],
      }),
    ).toMatch(/is not a page the browser opened/u);
  });

  // Fails if someone compares the query as written instead of by the shared
  // `pagePath`: the same view, its query encoded otherwise (%2D for -), is
  // the page the browser opened.
  it('takes the same query in another encoding', () => {
    const report = jobReportSchema.parse(
      (
        JSON.parse(
          fixture('agentrail-explore-real-traffic-query', 'report.json'),
        ) as { agent: unknown }
      ).agent,
    );
    const encodedOtherwise = {
      ...report,
      steps: report.steps.map((step) =>
        step.found?.kind === 'browser' && step.found.path.includes('?')
          ? {
              ...step,
              found: {
                ...step.found,
                path: '/analytics?view=agent%2Dtools',
              },
            }
          : step,
      ),
    };
    expect(
      jobReportProblem('web_app', encodedOtherwise, {
        pages: fixture(
          'agentrail-explore-real-traffic-query',
          'browser-pages.jsonl',
        ),
        productHosts: ['app-dev.useagentrail.test'],
      }),
    ).toBeNull();
  });

  // Fails if someone reads a full URL as the path by its path alone: a page
  // on another host, its path and query the product's, would pass for the
  // product's page.
  it('refuses a full URL on another host as the path', () => {
    const report = jobReportSchema.parse(
      (
        JSON.parse(
          fixture('agentrail-explore-real-traffic-query', 'report.json'),
        ) as { agent: unknown }
      ).agent,
    );
    const elsewhere = {
      ...report,
      steps: report.steps.map((step) =>
        step.found?.kind === 'browser' && step.found.path.includes('?')
          ? {
              ...step,
              found: {
                ...step.found,
                path: 'https://evil.example/analytics?view=agent-tools',
              },
            }
          : step,
      ),
    };
    expect(
      jobReportProblem('web_app', elsewhere, {
        pages: fixture(
          'agentrail-explore-real-traffic-query',
          'browser-pages.jsonl',
        ),
        productHosts: ['app-dev.useagentrail.test'],
      }),
    ).toMatch(/is not a page the browser opened/u);
  });

  // Fails if someone drops the query to match: the query is kept everywhere
  // (parent's decision), so another view of the same page is not the page
  // the browser opened.
  it('refuses the same page with another query', () => {
    const report = jobReportSchema.parse(
      (
        JSON.parse(
          fixture('agentrail-explore-real-traffic-query', 'report.json'),
        ) as { agent: unknown }
      ).agent,
    );
    const otherView = {
      ...report,
      steps: report.steps.map((step) =>
        step.found?.kind === 'browser' && step.found.path.includes('?')
          ? {
              ...step,
              found: { ...step.found, path: '/analytics?view=simulations' },
            }
          : step,
      ),
    };
    expect(
      jobReportProblem('web_app', otherView, {
        pages: fixture(
          'agentrail-explore-real-traffic-query',
          'browser-pages.jsonl',
        ),
        productHosts: ['app-dev.useagentrail.test', '*.useagentrail.test'],
      }),
    ).toMatch(/is not a page the browser opened/u);
  });
});
