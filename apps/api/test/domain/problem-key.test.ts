import type { WorkflowStep } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import type { KeyedFailure } from '../../src/domain/problem-key.js';
import { problemKey, problemKeyText } from '../../src/domain/problem-key.js';

// Labelled: Mailer's wf_send_email, step s2 sends an email by the SDK, the
// REST call or the batch call; step s3 reads it back.
const FACT = '01a18563-0000-7000-8000-000000000001';
const SEND: WorkflowStep = {
  key: 's2',
  title: 'Send an email',
  cites: [FACT],
  alternatives: [
    {
      key: 'node_sdk',
      surface: 'sdk',
      match: { kind: 'package_install', registry: 'npm', package: 'mailer' },
    },
    {
      key: 'rest',
      surface: 'api',
      match: {
        kind: 'request',
        method: 'post',
        host: 'api.mailer.test',
        path: '/emails',
      },
    },
    {
      key: 'rest_batch',
      surface: 'api',
      match: {
        kind: 'request',
        method: 'post',
        host: 'api.mailer.test',
        path: '/emails/batch',
      },
    },
  ],
};
const READ_BACK: WorkflowStep = {
  key: 's3',
  title: 'Read the email back',
  cites: [FACT],
  alternatives: [
    {
      key: 'rest',
      surface: 'api',
      match: {
        kind: 'request',
        method: 'GET',
        host: 'api.mailer.test',
        path: '/emails/{id}',
      },
    },
  ],
};

function failure(fields: Partial<KeyedFailure>): KeyedFailure {
  return {
    surface: 'api',
    failureKind: 'product_api_error',
    responseStatus: 404,
    errorCode: 'not_found',
    responseText: null,
    subjectPlace: null,
    step: null,
    matchedAlternativeKey: null,
    ...fields,
  };
}

describe('the place in a problem key', () => {
  it.each([
    {
      case: 'the alternative the run matched on the failure surface',
      failure: failure({ step: SEND, matchedAlternativeKey: 'rest_batch' }),
      place: 'POST /emails/batch',
    },
    {
      case: "the step's first alternative on the surface when the match is on another",
      failure: failure({ step: SEND, matchedAlternativeKey: 'node_sdk' }),
      place: 'POST /emails',
    },
    {
      case: 'a docs page as run, host kept and query dropped',
      failure: failure({
        surface: 'docs',
        failureKind: 'product_docs_problem',
        subjectPlace:
          'https://mailer.test/docs/api-reference/emails/retrieve-email?lang=node#response',
        step: READ_BACK,
      }),
      place: 'mailer.test/docs/api-reference/emails/retrieve-email',
    },
    {
      case: 'a docs page whose slug holds digits, as run',
      // captured: test/fixtures/agent-journeys/calcom-api-docs.json
      failure: failure({
        surface: 'docs',
        failureKind: 'product_docs_problem',
        subjectPlace:
          'https://cal.test/docs/api-reference/v2/oauth/post-v2oauth-refresh',
      }),
      place: 'cal.test/docs/api-reference/v2/oauth/post-v2oauth-refresh',
    },
    {
      case: 'a page URL with a query and no path, as run',
      failure: failure({
        surface: 'website',
        failureKind: 'product_docs_problem',
        subjectPlace: 'https://mailer.test?ref=nav',
      }),
      place: 'mailer.test',
    },
  ])('$case', ({ failure: keyed, place }) => {
    expect(problemKey(keyed).place).toBe(place);
  });

  it.each([
    { id: 'a uuid', asRun: 'get /emails/4f0c2b7e-3c1d-4b8a-9e2f-1a2b3c4d5e6f' },
    {
      id: "the recommendations LLD's prefixed id",
      asRun: 'get /emails/po_31x',
    },
    {
      id: 'a full URL',
      asRun: 'GET https://api.mailer.test/emails/po_31x?expand=tags',
    },
  ])('reads the template and $id as run as one place', ({ asRun }) => {
    const fromWorkflow = failure({ step: READ_BACK });
    const fromJudging = failure({ subjectPlace: asRun });

    expect(problemKeyText(problemKey(fromJudging))).toBe(
      problemKeyText(problemKey(fromWorkflow)),
    );
  });
});
