import {
  SIMULATION_SIGNED_IN_STATES,
  type SimulationPageNode,
  type SimulationPagePurpose,
} from '@agentrail/contracts';

/**
 * A page of the run's browser, asked of Claude Haiku:
 * the flattened accessibility tree first, one node per line, then the
 * purpose's question last, with structured output. No examples until real
 * pages are captured (plan M3); a change raises VERSION.
 */
export const PERSONA_PAGE_VERSION = 3;

export const PAGE_SYSTEM =
  'You read a web page\'s accessibility tree, one node per line as `n role "name"`, and name what is asked by the nodes\' numbers.';

const QUESTION: Readonly<Record<SimulationPagePurpose, string>> = {
  login_fields:
    'Which node numbers are the login field, the password field and the submit button? Use only node numbers listed in <page> (1 or higher).',
  consent_button:
    'Which node number is the button that approves the request? Answer with null if no button on the page approves the request; never invent a negative or unlisted node number.',
  signed_in: [
    'Which one is this page?',
    'signed_in: the working product, signed in.',
    'signed_out: a sign-in page, or a screen saying the session expired or you were signed out.',
    'second_factor: a page asking for a second factor, such as an authenticator code, a text message code or a security key.',
    'error: a page showing an account, organization or app error, such as "Organization unavailable" or "You no longer have access".',
  ].join('\n'),
};

export function pageUser(
  purpose: SimulationPagePurpose,
  page: { readonly url: string; readonly nodes: readonly SimulationPageNode[] },
): string {
  return [
    `<page url="${page.url}">`,
    ...page.nodes.map((node) =>
      node.value === undefined
        ? `${String(node.n)} ${node.role} ${JSON.stringify(node.name)}`
        : `${String(node.n)} ${node.role} ${JSON.stringify(node.name)} value=${JSON.stringify(node.value)}`,
    ),
    '</page>',
    QUESTION[purpose],
  ].join('\n');
}

/**
 * A node's number; Anthropic's structured output refuses numeric bounds
 * (`minimum`/`maximum`) with HTTP 400, so the 1-based range is carried in
 * `description` and enforced by Zod and the page-node check in code.
 */
const NODE = {
  type: 'integer',
  description: 'A node number from <page> (1 or higher).',
} as const;

const CONSENT_BUTTON_NODE = {
  type: ['integer', 'null'],
  description:
    'A node number from <page> (1 or higher), or null when no button approves the request.',
} as const;

export function pageSchema(purpose: SimulationPagePurpose) {
  if (purpose === 'login_fields') {
    return {
      type: 'object',
      properties: { login: NODE, password: NODE, submit: NODE },
      required: ['login', 'password', 'submit'],
      additionalProperties: false,
    } as const;
  }
  if (purpose === 'consent_button') {
    return {
      type: 'object',
      properties: { node: CONSENT_BUTTON_NODE },
      required: ['node'],
      additionalProperties: false,
    } as const;
  }
  return {
    type: 'object',
    properties: {
      state: { type: 'string', enum: SIMULATION_SIGNED_IN_STATES },
    },
    required: ['state'],
    additionalProperties: false,
  } as const;
}
