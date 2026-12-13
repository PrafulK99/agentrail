import { afterEach, describe, expect, it } from 'vitest';

import { createSlackMessenger } from '../../../src/adapters/integration-vendors/slack.js';
import {
  closeVendorServers,
  serveVendorAnswers,
} from '../../support/vendor-answers.js';

afterEach(closeVendorServers);

describe('Slack journey alert posts', () => {
  // Fails if someone throws Slack's `channel_not_found` like any other
  // refusal: the first alert's Slack step would fail and retry against a
  // channel that is gone, instead of the stop recording it as unavailable.
  it('answers channel_unavailable when Slack no longer finds the channel', async () => {
    // Slack answers a refused post 200 with `ok: false` and its code
    // (https://docs.slack.dev/reference/methods/chat.postMessage#errors).
    const { baseUrl } = await serveVendorAnswers({
      'POST /chat.postMessage': {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: { ok: false, error: 'channel_not_found' },
      },
    });

    const posted = await createSlackMessenger({
      requestTimeoutMs: 5_000,
      apiBaseUrl: baseUrl,
    }).postMessage({
      token: 'xoxb-test',
      channel: 'C0AGENTALRT',
      message: {
        tone: 'alert',
        heading: 'Agents stopped at a new step on Mailer',
        lines: [],
        links: [],
      },
    });

    expect(posted).toEqual({
      kind: 'channel_unavailable',
      code: 'channel_not_found',
    });
  });

  // Fails if someone puts every line back into one section: a daily summary
  // listing Mailer's many jobs runs past Slack's 3000 characters a section
  // holds, and Slack refuses the whole message, so nobody sees the summary.
  it('splits lines past one section into sections Slack accepts', async () => {
    const { baseUrl, received } = await serveVendorAnswers({
      'POST /chat.postMessage': {
        status: 200,
        headers: { 'content-type': 'application/json' },
        body: { ok: true, ts: '1763215800.000100' },
      },
    });
    // Forty jobs, each line about a hundred characters: four thousand in all.
    const lines = Array.from({ length: 40 }, (_, index) => ({
      lead: `Send email ${String(index)}:`,
      text: `3 of 9 stopped (up from 1). 3 at "Send the email" (422 Unprocessable Entity).`,
    }));

    await createSlackMessenger({
      requestTimeoutMs: 5_000,
      apiBaseUrl: baseUrl,
    }).postMessage({
      token: 'xoxb-test',
      channel: 'C0AGENTALRT',
      message: {
        tone: 'summary',
        heading: 'Mailer: where agents stopped in the last 24 hours',
        lines,
        links: [],
      },
    });

    const sent = JSON.parse(received[0]?.body ?? '{}') as {
      blocks: { type: string; text?: { text: string } }[];
    };
    const sections = sent.blocks
      .slice(1)
      .map((block) => block.text?.text ?? '');
    expect(sections.length).toBeGreaterThan(1);
    for (const text of sections) expect(text.length).toBeLessThanOrEqual(3000);
    expect(sections.join('\n').split('\n')).toHaveLength(lines.length);
  });
});
