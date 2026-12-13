import { describe, expect, it } from 'vitest';

import { maskedAnswer } from '../../src/domain/answer-masking.js';

const NO_STATUS = { responseStatus: null, errorCode: null };

// Captured rows are first error lines from production records (the run and
// stored seq named); labelled rows are shapes production has not produced.
describe('the masked answer', () => {
  it.each([
    {
      record: 'captured: run 01a17aa8-4d86-7ad9-afab-f0878b180a7f, seq 164',
      line: 'curl: (22) The requested URL returned error: 404',
      answer: 'curl: (<number>) The requested URL returned error: 404',
    },
    {
      record: 'captured: run 01a18563-2d37-770e-bf0f-83fb60b4fe08, seq 321',
      line: 'curl: (22) The requested URL returned error: 401',
      answer: 'curl: (<number>) The requested URL returned error: 401',
    },
    {
      record: 'captured: run 01a17ac3-dd96-776e-bb6c-15f9aefdb66b, seq 3',
      line: 'npm error 404 Not Found - GET https://registry.npmjs.org/@greptile%2fcli - Not found',
      answer:
        'npm error 404 Not Found - GET registry.npmjs.org/@greptile%2fcli - Not found',
    },
    {
      record: 'captured: run 01a18563-2dc3-7b0c-9fe6-188562078976, seq 31',
      line: 'Agentrail API returned HTTP 404 Not Found for https://api.agentrail.co/v1/leaderboard/companies/stripe.com. NOT_FOUND: This company does not exist or you do not have access to it. (requestId: 6c1fe174-45ca-4b0b-97de-8ca2df8979d6)',
      answer:
        'Agentrail API returned HTTP 404 Not Found for api.agentrail.co/v1/leaderboard/companies/stripe.com. NOT_FOUND: This company does not exist or you do not have access to it. (requestId: <id>)',
    },
    {
      record: 'captured: run 01a18436-ebde-7dce-ae43-72dbc219edba, seq 28',
      line: "ModuleNotFoundError: No module named 'mcp.server.fastmcp'. This is mcp 2.x, where FastMCP was renamed to MCPServer (from mcp.server.mcpserver import MCPServer) and other APIs changed; see the migration guide at https://py.sdk.modelcontextprotocol.test/v2/migration/#fastmcp-renamed-to-mcpserver or pin 'mcp<2' to keep running v1 code.",
      answer:
        "ModuleNotFoundError: No module named 'mcp.server.fastmcp'. This is mcp 2.x, where FastMCP was renamed to MCPServer (from mcp.server.mcpserver import MCPServer) and other APIs changed; see the migration guide at py.sdk.modelcontextprotocol.test/v2/migration/ or pin 'mcp<2' to keep running v1 code.",
    },
    {
      record: "labelled: the recommendations LLD's example",
      line: 'Payout po_31x not found',
      answer: 'Payout <id> not found',
    },
    {
      record: 'labelled: Mailer, a list read with a query',
      line: 'GET https://api.mailer.test/emails?limit=50 returned 429 Too Many Requests',
      answer: 'GET api.mailer.test/emails returned 429 Too Many Requests',
    },
    {
      record: 'labelled: Mailer, a key the runtime marked',
      line: 'API key [argus-secret-----------------] is invalid',
      answer: 'API key <secret> is invalid',
    },
  ])('$record', ({ line, answer }) => {
    expect(maskedAnswer({ ...NO_STATUS, responseText: line })).toBe(answer);
  });

  // labelled: Mailer's answers, stored by judging as status and code.
  it.each([
    {
      stored: { responseStatus: 422, errorCode: 'validation_error' },
      line: 'The `to` field is missing.',
      answer: '422 validation_error',
    },
    {
      stored: { responseStatus: 404, errorCode: null },
      line: 'Email not found',
      answer: '404',
    },
    { stored: NO_STATUS, line: null, answer: 'no answer' },
  ])('reads $answer', ({ stored, line, answer }) => {
    expect(maskedAnswer({ ...stored, responseText: line })).toBe(answer);
  });
});
