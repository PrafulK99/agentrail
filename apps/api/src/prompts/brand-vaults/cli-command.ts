import type { QuestionModel } from '../../ports/model-client.js';
import { z } from 'zod';

import type { ExtractionExample } from './extraction-system.js';

/**
 * One closed extraction question,
 * asked of one `--help` output of the company's CLI at a time: the commands it lists.
 * Each value carries an exact excerpt that code looks for in the output. A
 * change of wording or examples is a new version.
 *
 * Written to Anthropic's "Prompting best practices", read 2026-11-03:
 * https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/claude-prompting-best-practices
 * ("Use examples effectively", "Be clear and direct"). The examples are
 * real: passages copied exactly from help captured on 2026-11-05
 * (agentrail/apps/simulation-runner/test/fixtures/cli-help/), in two of the shapes
 * CLIs print, answered by hand from the same output. The question says why
 * the command is written whole: an agent types it.
 */

export const CLI_COMMAND_ANSWER_SCHEMA = z.strictObject({
  values: z.array(
    z.strictObject({
      command: z.string(),
      excerpt: z.string(),
    }),
  ),
});

/** The same shape as the JSON Schema structured output constrains the answer to. */
export const CLI_COMMAND_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['values'],
  properties: {
    values: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['command', 'excerpt'],
        properties: {
          command: { type: 'string' },
          excerpt: { type: 'string' },
        },
      },
    },
  },
} as const;

export const CLI_COMMAND_EXAMPLES: ExtractionExample<
  z.infer<typeof CLI_COMMAND_ANSWER_SCHEMA>
>[] = [
  {
    company: 'Mailer (mailer.example)',
    source: 'cli+npm://mailer-cli@2.27.1/--help',
    passage:
      'Usage: mailer [options] [command]\n\nMailer CLI — email for developers\n\nCommands:\n  login [options]               Save a Mailer API key\n  emails                        Send and manage emails',
    answer: {
      values: [
        {
          command: 'mailer login',
          excerpt: 'login [options]               Save a Mailer API key',
        },
        {
          command: 'mailer emails',
          excerpt: 'emails                        Send and manage emails',
        },
      ],
    },
  },
  {
    company: 'Neon (neon.com)',
    source: 'cli+npm://neonctl@8.23.1/--help',
    passage:
      'neonctl <command> [options]\n\nCommands:\nneonctl api-keys\n└────────────────>    Manage API keys [aliases: api-key]\nneonctl branches\n└────────────────>    Manage branches [aliases: branch]',
    answer: {
      values: [
        { command: 'neonctl api-keys', excerpt: 'neonctl api-keys' },
        { command: 'neonctl branches', excerpt: 'neonctl branches' },
      ],
    },
  },
];

/**
 * The model every extraction question is asked of: the user's choice
 * (2026-11-06), Haiku 5.5.
 */
export const EXTRACTION_MODEL: QuestionModel = {
  provider: 'anthropic',
  id: 'claude-haiku-5-5',
};

export const CLI_COMMAND_QUESTION = {
  id: 'cli-command',
  version: 1,
  model: EXTRACTION_MODEL.id,
  question:
    "This page is the --help output of {main}'s command-line tool. Which commands does it list? Write each command whole, as a person would type it: the program's name from the usage line, any parent commands the usage line shows, then the listed command, without options or arguments. Leave out help and completion commands.",
  examples: CLI_COMMAND_EXAMPLES,
} as const;
