import { describe, expect, it } from 'vitest';

import {
  jobListerMessages,
  jobListerOutputSchema,
} from '../../src/prompts/brand-vaults/job-lister.js';
import { LIST_LAYOUTS } from '../../src/prompts/brand-vaults/list-prompts.js';
import { profileMessages } from '../../src/prompts/brand-vaults/profile.js';
import { siteReaderMessages } from '../../src/prompts/brand-vaults/site-reader.js';

/**
 * What the site reader and job lister send, built from their inputs: a
 * company never reads its own pages as a worked or a wrong example, and a
 * closed set the question has nothing in is not sent.
 */

const both = (messages: { system: string; user: string }) =>
  `${messages.system}\n${messages.user}`;

const jobLister = (company: { name: string; domain: string }) =>
  both(
    jobListerMessages({
      company,
      line: { name: 'Transactional email', line: null },
      otherLines: [],
      category: null,
      audiences: [],
      situations: [],
      surfaces: [],
      documents: '',
      layout: LIST_LAYOUTS.documents_first,
      problems: [],
      signedIn: false,
    }),
  );

describe('the understanding prompts', () => {
  it.each(['documents_first', 'developer_message'] as const)(
    'leave out the example of the company being read (%s)',
    (layout) => {
      // Fails if someone sends every example to every company: Example Mail would
      // read its own pages as the worked answer and copy it back.
      const reader = both(
        siteReaderMessages({
          domain: 'example.com',
          lines: [{ name: 'Transactional email', line: null }],
          documents: '',
          layout: LIST_LAYOUTS[layout],
          problems: [],
        }),
      );
      expect(reader).not.toContain('<example company="example.com">');
      expect(reader).toContain('<example company="build.example.net">');
      const lister = jobLister({ name: 'Example Mail', domain: 'example.com' });
      expect(lister).not.toContain('<example company="example.com">');
      expect(lister).toContain('<example company="build.example.net">');
    },
  );

  it("leaves out the company's own sentence from the rules and the profile note", () => {
    // Fails if someone sends shopco's "stop" sentence or a company's dropped
    // line to every company: shopco and Example Build would read their own answer.
    const reader = (domain: string) =>
      both(
        siteReaderMessages({
          domain,
          lines: [{ name: 'shopco machines', line: null }],
          documents: '',
          layout: LIST_LAYOUTS.documents_first,
          problems: [],
        }),
      );
    const stop = 'Stop rebuilding the same environment.';
    expect(reader('machines.example.org')).not.toContain(stop);
    expect(reader('example.com')).toContain(stop);
    const service = 'Review cloud configuration, CI/CD, monitoring';
    expect(reader('example.org')).not.toContain(service);
    expect(reader('example.com')).toContain(service);
    const profile = (domain: string) =>
      both(profileMessages({ domain, documents: '' }));
    expect(profile('build.example.net')).not.toContain('Testpods');
    expect(profile('build.example.net')).toContain('Self-hostable');
    expect(profile('machines.example.org')).not.toContain('Self-hostable');
    expect(profile('machines.example.org')).toContain('Testpods');
  });

  it.each(['documents_first', 'developer_message'] as const)(
    'sends a line with only public pages the prompt it had before signed-in views (%s)',
    async (layout) => {
      // Fails if someone sends the screen-operations rule to a line with no
      // signed-in view: measured on Wingtip's public pages, it cut the main job.
      const input = {
        company: { name: 'Example Mail', domain: 'example.com' },
        line: { name: 'Transactional email', line: null },
        otherLines: ['Broadcasts'],
        category: {
          category: 'email API',
          need: 'send email from an application',
        },
        audiences: ['developers'],
        situations: [
          {
            id: 's1',
            text: 'an application sends its email through a provider the team wants to leave',
            wants: 'the application sending through a new provider',
          },
        ],
        surfaces: [{ id: 'u1', kind: 'api', address: 'api.example.com' }],
        documents:
          '<document id="d1" source="https://example.com/llms.txt" kind="docs_index">\n- Send transactional email.\n</document>',
        layout: LIST_LAYOUTS[layout],
        problems: [],
        signedIn: false,
      };
      const messages = jobListerMessages(input);
      expect(both(jobListerMessages({ ...input, signedIn: true }))).toContain(
        'operating a screen of the signed-in product',
      );
      expect(both(messages)).not.toContain('operating a screen');
      await expect(both(messages)).toMatchFileSnapshot(
        `__snapshots__/job-lister-public-${layout}.txt`,
      );
    },
  );

  it("leaves out the company's own wrong jobs from the never-list", () => {
    // Fails if someone keeps a company's own past mistakes in its prompt:
    // Example Bot would be told its sign-in job is a known wrong one.
    expect(
      jobLister({ name: 'Example Bot', domain: 'bot.example.org' }),
    ).not.toContain('Authenticate with a password');
    expect(
      jobLister({ name: 'Example Mail', domain: 'example.com' }),
    ).toContain('Authenticate with a password');
  });

  it('sends no empty closed set', () => {
    // Fails if someone sends the surfaces or situations a line has none of
    // as an empty enum: structured output refuses or forces a value.
    const schema = JSON.stringify(
      jobListerOutputSchema({
        documents: ['d1'],
        surfaces: [],
        situations: [],
      }),
    );
    expect(schema).not.toContain('"surfaces"');
    expect(schema).not.toContain('"serves"');
    expect(schema).not.toMatch(/"enum":\[\]/u);
  });
});
