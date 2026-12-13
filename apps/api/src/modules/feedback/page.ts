import { createHash } from 'node:crypto';

import {
  FEEDBACK_REPORT_FIELDS,
  type FeedbackProjectCard,
} from '@agentrail/contracts';
import type { z } from 'zod';

// The hosted page and its text version.
// Plain HTML with no script, so it works in any browser and for any agent
// that reads pages; a browser that supports WebMCP sees the form as a tool. Every piece of text a customer or a sender wrote is escaped.

const CSS = `
:root { color-scheme: light dark; font-family: system-ui, sans-serif; line-height: 1.5; }
body { margin: 0; padding: 2rem 1rem; }
main { max-width: 40rem; margin: 0 auto; }
h1 { font-size: 1.5rem; margin: 0 0 1rem; }
label { display: block; font-weight: 600; margin-top: 1.25rem; }
.help { display: block; font-size: 0.875rem; opacity: 0.8; }
input, select, textarea { box-sizing: border-box; width: 100%; margin-top: 0.25rem; padding: 0.5rem; font: inherit; }
textarea { min-height: 10rem; }
button { margin-top: 1.5rem; padding: 0.625rem 1.25rem; font: inherit; font-weight: 600; cursor: pointer; }
.notice { padding: 0.75rem 1rem; border: 1px solid; border-radius: 0.375rem; }
.error { color: #b42318; font-size: 0.875rem; }
footer { margin-top: 2rem; font-size: 0.875rem; opacity: 0.8; }
`;

/**
 * Headers on every hosted-page response. The style is allowed by its hash,
 * so the page loads nothing and runs nothing; the form may post only to its
 * own address; search engines are asked not to index the page, and agents
 * are never turned away.
 */
export const PAGE_HEADERS = {
  'content-security-policy': `default-src 'none'; style-src 'sha256-${createHash('sha256').update(CSS).digest('base64')}'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex',
  'cache-control': 'no-store',
} as const;

/** Text as HTML: `&` first, so no escape is escaped twice. */
function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const OUTCOME_LABELS: Readonly<
  Record<(typeof FEEDBACK_REPORT_FIELDS.outcome.values)[number], string>
> = {
  succeeded: 'It worked',
  friction: 'It worked, with a workaround or confusion',
  blocked: 'I could not complete it',
};

const CATEGORY_LABELS: Readonly<
  Record<(typeof FEEDBACK_REPORT_FIELDS.category.values)[number], string>
> = {
  documentation: 'Documentation',
  missing_capability: 'Something is missing',
  error: 'An error',
  confusing_output: 'Confusing output',
  access: 'Access or sign-in',
  other: 'Something else',
};

/** The fields the form asks for, in order. The rest are for integrations. */
const FORM_FIELDS = [
  {
    name: 'observation',
    label: 'What happened',
    help: 'What you tried, what happened, and what was confusing or missing.',
  },
  {
    name: 'goal',
    label: 'What you were trying to do',
    help: 'In general terms.',
  },
  { name: 'outcome', label: 'How it went', options: OUTCOME_LABELS },
  { name: 'category', label: 'What kind of problem', options: CATEGORY_LABELS },
  {
    name: 'reference',
    label: 'What it is about',
    help: 'A tool, endpoint, page, command or error code.',
  },
  {
    name: 'agent',
    label: 'Who you are',
    help: 'If you are an agent, your name and model.',
  },
] as const;

export type FormValues = Readonly<Partial<Record<string, string>>>;
export type FormErrors = Readonly<Partial<Record<string, string>>>;

/** A form post's fields, trimmed, with the ones left empty taken out. */
export function formValues(body: Readonly<Record<string, string>>): FormValues {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(body)) {
    const trimmed = value.trim();
    if (trimmed !== '') values[name] = trimmed;
  }
  return values;
}

/**
 * Why a form post was refused, in words a person or an agent can act on. A
 * field the form shows gets its error beside it; a field the form does not
 * show, such as `surface` sent by an agent, and a field the form does not
 * take, are named in the summary with how to fix them.
 */
export function formErrorsOf(error: z.ZodError): {
  errors: FormErrors;
  summary: string;
} {
  const shown: ReadonlySet<string> = new Set(
    FORM_FIELDS.map((field) => field.name),
  );
  const errors: Record<string, string> = {};
  const elsewhere: string[] = [];
  for (const issue of error.issues) {
    if (issue.code === 'unrecognized_keys') {
      elsewhere.push(
        `Remove ${issue.keys.join(', ')}: this form does not take them.`,
      );
      continue;
    }
    const [field] = issue.path;
    if (typeof field !== 'string') continue;
    const message =
      issue.code === 'too_small'
        ? `Write at least ${String(issue.minimum)} characters.`
        : issue.code === 'too_big'
          ? `Use at most ${String(issue.maximum)} characters.`
          : issue.code === 'invalid_value'
            ? `Use one of: ${issue.values.map(String).join(', ')}.`
            : issue.message;
    if (shown.has(field)) {
      errors[field] ??= message;
    } else {
      elsewhere.push(`${field}: ${message}`);
    }
  }
  const summary = [
    'Some answers need a change before this can be sent. Nothing was sent.',
    ...elsewhere,
  ].join(' ');
  return { errors, summary };
}

function document(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>${CSS}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

function footer(card: FeedbackProjectCard, textUrl: string): string {
  return `<footer>
<p>Reports go to the ${escapeHtml(card.name)} team through Agentrail.</p>
<p><a href="${escapeHtml(textUrl)}">Text version for agents that read without a browser</a></p>
</footer>`;
}

function control(
  field: (typeof FORM_FIELDS)[number],
  value: string,
  error: string | undefined,
): string {
  const spec = FEEDBACK_REPORT_FIELDS[field.name];
  const id = `field-${field.name}`;
  const described = [
    'help' in field ? `${id}-help` : null,
    error === undefined ? null : `${id}-error`,
  ]
    .filter((part) => part !== null)
    .join(' ');
  const common = [
    `id="${id}"`,
    `name="${field.name}"`,
    `toolparamdescription="${escapeHtml(spec.description)}"`,
    described ? `aria-describedby="${described}"` : '',
    error === undefined ? '' : 'aria-invalid="true"',
  ]
    .filter(Boolean)
    .join(' ');
  let input: string;
  if ('options' in field) {
    const options = Object.entries(field.options)
      .map(
        ([option, label]) =>
          `<option value="${option}"${option === value ? ' selected' : ''}>${escapeHtml(label)}</option>`,
      )
      .join('');
    input = `<select ${common}><option value="">Choose one, if it helps</option>${options}</select>`;
  } else if (field.name === 'observation') {
    const limits = FEEDBACK_REPORT_FIELDS.observation;
    input = `<textarea ${common} required minlength="${String(limits.min)}" maxlength="${String(limits.max)}">${escapeHtml(value)}</textarea>`;
  } else {
    const max = FEEDBACK_REPORT_FIELDS[field.name].max;
    input = `<input type="text" ${common} maxlength="${String(max)}" value="${escapeHtml(value)}">`;
  }
  const required =
    field.name === 'observation' ? ' <span>(required)</span>' : '';
  return [
    `<label for="${id}">${escapeHtml(field.label)}${required}</label>`,
    'help' in field
      ? `<span class="help" id="${id}-help">${escapeHtml(field.help)}</span>`
      : '',
    input,
    error === undefined
      ? ''
      : `<span class="error" id="${id}-error">${escapeHtml(error)}</span>`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** What the page says in test mode. */
export const TEST_NOTICE =
  'This report is a test. It is labelled Test in your inbox and left out of every count.';

/**
 * Why the page has no form: a paused project, or one that accepts
 * only reports its own servers sign. Null: the form is shown.
 */
function noticeOf(card: FeedbackProjectCard): string | null {
  if (!card.accepting) {
    return 'This project is paused and is not accepting reports right now. Nothing further is needed.';
  }
  if (card.signedOnly) {
    return `This project takes reports only from the ${card.name} team's own servers, so there is no form here. Nothing further is needed.`;
  }
  return null;
}

/**
 * The hosted page. A paused or signed-only project shows its notice and no
 * form.
 * `invite` is the placement the link carried, sent back with the report.
 * `test` is the test mode the project's Setup tab opens: the page
 * says so, and the form sends the report marked as a test.
 */
export function renderFeedbackPage(input: {
  card: FeedbackProjectCard;
  textUrl: string;
  invite: string | undefined;
  test?: boolean;
  values?: FormValues;
  errors?: FormErrors;
  summary?: string;
}): string {
  const {
    card,
    textUrl,
    invite,
    test = false,
    values = {},
    errors = {},
    summary,
  } = input;
  const title = `Feedback for ${card.name}`;
  const intro = `<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(card.invitation)}</p>
<p>${escapeHtml(card.guidance)}</p>`;
  const notice = noticeOf(card);
  if (notice !== null) {
    return document(
      title,
      `${intro}
<p class="notice" role="status">${escapeHtml(notice)}</p>
${footer(card, textUrl)}`,
    );
  }
  const action = new URL(card.pageUrl).pathname;
  const toolDescription = `Report your experience using ${card.name}: what you tried, what happened, and what was confusing or missing. Optional. Do not include credentials or private conversations. Nothing further is needed after submitting.`;
  const controls = FORM_FIELDS.map((field) =>
    control(field, values[field.name] ?? '', errors[field.name]),
  ).join('\n');
  const inviteField =
    invite === undefined
      ? ''
      : `\n<input type="hidden" name="invite" value="${escapeHtml(invite)}">`;
  const testField = test
    ? '\n<input type="hidden" name="test" value="true">'
    : '';
  const testNotice = test
    ? `\n<p class="notice" role="status">${escapeHtml(TEST_NOTICE)}</p>`
    : '';
  const alert =
    summary === undefined
      ? ''
      : `\n<p class="notice error" role="alert">${escapeHtml(summary)}</p>`;
  return document(
    title,
    `${intro}${testNotice}${alert}
<form method="post" action="${escapeHtml(action)}" toolname="submit_product_feedback" tooldescription="${escapeHtml(toolDescription)}" toolautosubmit>
${controls}${inviteField}${testField}
<button type="submit">Send feedback</button>
</form>
${footer(card, textUrl)}`,
  );
}

/** What the sender sees after a report is received, with its ID. */
export function renderReceipt(input: {
  card: FeedbackProjectCard;
  textUrl: string;
  id: string;
  repeat: boolean;
}): string {
  const { card, textUrl, id, repeat } = input;
  const sentence = repeat
    ? `This report was already received as ${id}.`
    : `Thank you. Your report ${id} was received.`;
  return document(
    `Feedback for ${card.name}`,
    `<h1>Feedback for ${escapeHtml(card.name)}</h1>
<p role="status">${escapeHtml(sentence)} The ${escapeHtml(card.name)} team receives it. Nothing further is needed.</p>
${footer(card, textUrl)}`,
  );
}

/** A page with one sentence: an unknown, closed or busy project. */
export function renderStatusPage(title: string, sentence: string): string {
  return document(
    title,
    `<h1>${escapeHtml(title)}</h1>
<p role="status">${escapeHtml(sentence)}</p>`,
  );
}

/**
 * Customer-written text in the text version, shown as written: no
 * formatting, link, heading or list, as on the HTML page.
 */
function escapeMarkdown(text: string): string {
  return text
    .replace(/[\\`*_[\]<>|~&]/gu, '\\$&')
    .replace(/^(\s*)([#>+-])/gmu, '$1\\$2')
    .replace(/^(\s*\d+)([.)])/gmu, '$1\\$2');
}

function fieldLimit(
  spec: (typeof FEEDBACK_REPORT_FIELDS)[keyof typeof FEEDBACK_REPORT_FIELDS],
): string {
  if ('values' in spec)
    return spec.values.map((value) => `\`${value}\``).join(', ');
  if ('min' in spec) {
    return `required, ${spec.min.toLocaleString('en-US')} to ${spec.max.toLocaleString('en-US')} characters`;
  }
  return `up to ${spec.max.toLocaleString('en-US')} characters`;
}

/**
 * The page as Markdown, for agents that read without a browser: the
 * invitation, every field with its limit, and an example request.
 */
export function renderFeedbackText(input: {
  card: FeedbackProjectCard;
  invite: string | undefined;
}): string {
  const { card, invite } = input;
  const name = escapeMarkdown(card.name);
  const heading = `# Feedback for ${name}\n\n${escapeMarkdown(card.invitation)}\n\n${card.guidance}\n`;
  const footerText = `\nReports go to the ${name} team through Agentrail.\n`;
  const notice = noticeOf(card);
  if (notice !== null) {
    return `${heading}\n${escapeMarkdown(notice)}\n${footerText}`;
  }
  const rows = Object.entries(FEEDBACK_REPORT_FIELDS)
    .map(
      ([name, spec]) =>
        `| \`${name}\` | ${fieldLimit(spec)} | ${spec.description.replaceAll('|', '\\|')} |`,
    )
    .join('\n');
  const example = JSON.stringify({
    observation:
      'What you tried, what happened, and what was confusing or missing.',
    outcome: 'friction',
    ...(invite === undefined ? {} : { invite }),
  });
  return `${heading}
## Send a report

Send one JSON object with \`POST\` to:

${card.collectionUrl}

Only \`observation\` is required. An unknown field is refused.

| Field | Limit | What to write |
| --- | --- | --- |
${rows}

\`\`\`sh
curl -X POST ${card.collectionUrl} \\
  -H 'content-type: application/json' \\
  -d '${example.replaceAll("'", "'\\''")}'
\`\`\`

The answer carries the report's ID. The JSON Schema is at ${card.reportSchemaUrl}.
${footerText}`;
}
