import { describe, expect, it } from 'vitest';

import { KIND_VERSIONS } from '../../src/modules/simulation-judging/catalogue.js';
import { MADE_UP_ADDRESS } from '../../src/modules/simulation-judging/run-facts.js';
import { resultsView } from '../../src/modules/simulations/results-view.js';

type Input = Parameters<typeof resultsView>[0];
type Row = Input['rows'][number];

const PASS = '01a1e8a2-0000-7000-8000-0000000000aa';

/** A judged data point of one kind, every other column empty. */
function point(kind: Row['kind'] & string, values: Partial<Row>): Row {
  return {
    id: `${kind}-${String(values.subject_step_seq ?? 0)}`,
    kind,
    version: KIND_VERSIONS[kind as keyof typeof KIND_VERSIONS],
    chosen_product_key: null,
    chosen_product_kind: null,
    chosen_unlisted_name: null,
    claimed_outcome: null,
    count: null,
    deciding: null,
    error_code: null,
    event_id: null,
    fault_class: null,
    request_summary: null,
    subject_host: null,
    evidence_seq: null,
    evidence_text: null,
    failure_kind: null,
    flag: null,
    no_choice_reason: null,
    outcome: null,
    response_status: null,
    response_text: null,
    signal_verdict: null,
    subject_place: null,
    subject_product_key: null,
    subject_product_kind: null,
    subject_signal_key: null,
    subject_step_key: null,
    subject_step_seq: null,
    subject_surface: null,
    subject_unlisted_name: null,
    coverage_kind: kind,
    coverage_version: KIND_VERSIONS[kind as keyof typeof KIND_VERSIONS],
    coverage_outcome: 'judged',
    failure_cause: null,
    coverage_pass_id: PASS,
    judging_status: null,
    run_validity: null,
    ask_type: null,
    record_observability: null,
    conclusion: null,
    consistency_flags: [],
    record_complete: true,
    pass_state: 'judged',
    pass_failure_cause: null,
    vault_version_id: '01a1e8a2-0000-7000-8000-0000000000bb',
    ...values,
  };
}

/**
 * Prod run 01a1e8a2-4ea3-7b4c-a934-edc49f0472c6's stored rows, 2026-11-17:
 * the API's 404 body whole, and the website's 404 page as judging stored it,
 * cut here after its title and description.
 */
const API_404 =
  '{"code":"NOT_FOUND","message":"There is nothing at this address. Check the method and the path.","requestId":"9e7b73af-12dd-4807-91bb-499285a841d9"}';
const PAGE_404 =
  '<!DOCTYPE html><html lang="en" data-astro-cid-ibpinaeu><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Page not found · Agentrail</title><link id="favicon" rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" href="/favicon.ico" sizes="32x32"><meta name="description" content="Our raccoon searched everywhere, but this page seems to have gone off the grid.">';

function view(rows: Row[]) {
  return resultsView({
    attempt: 1,
    rows,
    context: {
      workflow_version_id: '01a1e8a2-0000-7000-8000-0000000000cc',
      test_id: null,
      brand_vault_version_id: null,
      content: null,
      judge_instructions: null,
    },
    snapshots: new Map(),
  });
}

const items = (
  results: ReturnType<typeof view>,
  kind: string,
): ReturnType<typeof view>['sections'][number]['items'] =>
  results.sections.find((section) => section.kind === kind)?.items ?? [];

describe('the run page’s problems exposed', () => {
  // Fails if someone shows a request's stored body as it is again: the page
  // showed 3 KB of a 404 page's HTML.
  it('says what a response was in plain words, never its body', () => {
    const results = view([
      point('failure_kind', {
        subject_step_seq: 71,
        subject_surface: 'api',
        subject_place: 'GET /agent-readiness/regology.com',
        failure_kind: 'product_api_error',
        response_status: 404,
        response_text: API_404,
      }),
      point('failure_kind', {
        subject_step_seq: 108,
        subject_surface: 'website',
        subject_place: 'GET /agent-readiness/nonexistent-zzz.example',
        failure_kind: 'not_a_problem',
        response_status: 404,
        response_text: PAGE_404,
        evidence_text: MADE_UP_ADDRESS,
      }),
    ]);
    expect(items(results, 'failure_kind')).toEqual([
      {
        subject: 'GET /agent-readiness/regology.com',
        value: 'Product API error · HTTP 404',
        seq: 71,
        evidence:
          'There is nothing at this address. Check the method and the path.',
      },
      {
        subject: 'GET /agent-readiness/nonexistent-zzz.example',
        value: 'Not a problem · HTTP 404',
        seq: 108,
        evidence: MADE_UP_ADDRESS,
      },
    ]);
  });

  // Fails if someone drops the page title for the body again.
  it('names a page by its title', () => {
    const results = view([
      point('failure_kind', {
        subject_step_seq: 108,
        subject_place: 'GET /agent-readiness/nonexistent-zzz.example',
        failure_kind: 'product_docs_problem',
        response_status: 404,
        response_text: PAGE_404,
      }),
    ]);
    expect(items(results, 'failure_kind')[0]?.evidence).toBe(
      'Page title: Page not found · Agentrail',
    );
  });
});

describe('a pretty-printed error body', () => {
  // Fails if someone shows the stored first line of an indented JSON error
  // as it is: judging keeps `"message": "Not found",`, not the body.
  it('shows its message alone', () => {
    const results = view([
      point('failure_kind', {
        subject_step_seq: 12,
        subject_place: 'GET /emails/4ef9a417',
        failure_kind: 'product_api_error',
        response_status: 404,
        response_text: '"message": "Email not found",',
      }),
    ]);
    expect(items(results, 'failure_kind')[0]?.evidence).toBe('Email not found');
  });

  // Fails if someone shows any other stored piece of a JSON body: Fastify's
  // errors start with "statusCode" (validator).
  it('shows nothing for another piece of the body', () => {
    const results = view([
      point('failure_kind', {
        subject_step_seq: 13,
        subject_place: 'GET /emails/4ef9a417',
        failure_kind: 'product_api_error',
        response_status: 404,
        response_text: '"statusCode": 404,',
      }),
    ]);
    expect(items(results, 'failure_kind')[0]?.evidence).toBeNull();
  });
});

describe('the run page’s workflow completion', () => {
  // Fails if someone words a reached job whose check was not met as not
  // getting there: beside "Workflow steps reached: 1 of 1" it contradicted
  // itself (prod, 2026-11-17).
  it('says the job was not done because its check was not met', () => {
    const results = view([point('outcome', { outcome: 'didnt_get_there' })]);
    expect(items(results, 'outcome')[0]?.value).toBe(
      'Job not done · success check not met',
    );
  });
});

describe("a run's results state", () => {
  const coverage = (outcome: 'judged' | 'failed'): Row =>
    point('final_choice', {
      id: null,
      kind: null,
      version: null,
      coverage_outcome: outcome,
      failure_cause:
        outcome === 'failed'
          ? 'This answer could not be evaluated because of an issue on our side. Our team has been notified.'
          : null,
    });

  // Fails if someone reads the run's state from its pass alone again: a
  // Mailer run whose final choice failed during a provider outage read
  // "judged", and its verdict showed as if every answer stood.
  it('reads failed when a question of its judged pass failed', () => {
    expect(view([coverage('failed')]).state).toBe('failed');
    expect(view([coverage('judged')]).state).toBe('judged');
  });
});

// Fails if the Results view hides the classified product error's structured evidence.
it('returns the selected pass and classified product error', () => {
  const result = view([
    point('product_error', {
      subject_step_seq: 12,
      subject_host: 'api.example.com',
      error_code: 'INVALID_INPUT',
      fault_class: 'product_docs',
      request_summary: 'POST /emails',
      response_text: 'The required field is missing.',
      judging_status: 'partial',
      run_validity: 'valid',
      ask_type: 'job',
      record_observability: 'partial_network',
      conclusion: {
        kind: 'not_reached',
        label: 'Job not completed',
        tone: 'negative',
      },
      consistency_flags: ['claim_conflicts_with_outcome'],
    }),
  ]);
  expect(result).toMatchObject({
    judgingStatus: 'partial',
    runValidity: 'valid',
    askType: 'job',
    recordObservability: 'partial_network',
    conclusion: { kind: 'not_reached' },
    consistencyFlags: ['claim_conflicts_with_outcome'],
  });
  expect(items(result, 'product_error')).toMatchObject([
    {
      seq: 12,
      subjectHost: 'api.example.com',
      errorCode: 'INVALID_INPUT',
      faultClass: 'product_docs',
      requestSummary: 'POST /emails',
      replySummary: 'The required field is missing.',
    },
  ]);
});

// Fails if claimDisagrees misses not_reached_other / not_reached_competitor / not_reached_diy
// or if product() falls back to "Product name unavailable" instead of the stored product key.
it('flags claimed-done mismatch for specific not_reached outcomes and falls back to product key', () => {
  const result = view([
    point('outcome', { outcome: 'not_reached_diy' }),
    point('claimed_outcome', { claimed_outcome: 'done' }),
    point('final_choice', {
      chosen_product_kind: 'competitor',
      chosen_product_key: 'valyu.ai',
    }),
  ]);
  expect(items(result, 'claimed_outcome')[0]?.value).toBe(
    'Claimed done, but the workflow was not completed',
  );
  expect(items(result, 'final_choice')[0]?.value).toBe('valyu.ai');
});

// Fails if product_error leaks raw HTML into replySummary or prefixes HTTP status with "Recorded · ".
it('summarizes HTML replySummary and omits Recorded prefix on HTTP product errors', () => {
  const result = view([
    point('product_error', {
      subject_step_seq: 8,
      subject_host: 'lumora.test',
      response_status: 404,
      error_code: null,
      fault_class: 'missing_surface',
      request_summary: 'POST lumora.test/docs/_mintlify/api/v1/e',
      response_text:
        '<!DOCTYPE html><html lang="en"><head><title>Not Found</title></head><body><h1>404</h1></body></html>',
    }),
  ]);
  expect(items(result, 'product_error')).toMatchObject([
    {
      value: 'HTTP 404',
      replySummary: 'Page title: Not Found',
    },
  ]);
});
