import type { PersonaOption, PersonaVia } from './agent-adapter.ts';
import { field, isObject } from './json.ts';
import { requestText } from './http.ts';

/**
 * Asking the run's default persona. The question goes to the credential
 * gateway at the run's own base URL -- the address and token the agent was
 * already handed -- and the gateway forwards it to the control plane, which
 * answers as the persona. Its instructions never come back: the agent can read
 * anything in this container, and it must not read them.
 *
 * The shapes are `agentrail/packages/contracts/src/simulations/persona.ts`, restated
 * here because the image runs this file with Node alone and has no packages.
 */

/** One of the attempt's earlier questions, and the persona's reply to it. */
export interface PersonaExchange {
  readonly asked: string;
  readonly reply: string;
}

/**
 * How many earlier exchanges go with a question
 * (`SIMULATION_PERSONA_EARLIER_LIMIT`): the persona keeps no record of what
 * it said, and without them it answered an agent that had stopped, on
 * something it had already said it did not have, again and again.
 */
export const PERSONA_EARLIER_LIMIT = 3;

export interface PersonaQuestion {
  readonly via: PersonaVia;
  readonly agentText: string;
  readonly options: readonly PersonaOption[];
  /** The last exchanges, oldest first; absent before the first reply. */
  readonly earlier?: readonly PersonaExchange[];
}

/**
 * What the simulated user does with its own hands before its words reach the
 * agent (runtime LLD 7.1). Only a run with a browser is offered either.
 */
export type PersonaAction =
  | { readonly kind: 'open_link'; readonly url: string }
  | { readonly kind: 'approve_consent' };

export type PersonaAnswer =
  /** `null` is the persona saying the agent is not waiting on it. */
  | {
      readonly kind: 'reply';
      readonly reply: string | null;
      readonly action?: PersonaAction;
    }
  /** It could not answer; the reason is what the record keeps. */
  | { readonly kind: 'failed'; readonly reason: string };

export type AskPersona = (question: PersonaQuestion) => Promise<PersonaAnswer>;

/**
 * `base` is the run's base URL, token and all, so it is never written down:
 * a failure names the status and body, or the network's own error.
 */
export function personaAt(base: string): AskPersona {
  return async (question) => {
    let answer;
    try {
      answer = await requestText(`${base}/persona`, 'POST', question);
    } catch (error: unknown) {
      // Only the request itself fails here -- a refused or reset connection, a
      // name that does not resolve -- and Node's message for those names the
      // address, never the path that holds the token.
      if (error instanceof Error) {
        return {
          kind: 'failed',
          reason: `the persona could not be asked: ${error.message}`,
        };
      }
      throw error;
    }
    return readAnswer(answer.status, answer.body);
  };
}

function readAnswer(status: number, body: string): PersonaAnswer {
  if (status === 200) {
    const reply = parseReply(body);
    if (reply !== undefined) return { kind: 'reply', ...reply };
  }
  return {
    kind: 'failed',
    reason: `the persona answered ${String(status)}: ${failureOf(body)}`,
  };
}

/**
 * What a failure says: the sentence of an error envelope -- the API's
 * `{ code, message, requestId }`, passed on by the gateway -- or the body
 * whole when it is not JSON, such as the gateway's own plain-text refusals.
 */
function failureOf(body: string): string {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return body;
    throw error;
  }
  const message = field(value, 'message');
  return typeof message === 'string' ? message : body;
}

/** `{ reply, action? }`, or `undefined` for anything else. */
function parseReply(
  body: string,
): { reply: string | null; action?: PersonaAction } | undefined {
  // A 200 that is not a JSON object is not an answer; the caller records it
  // whole.
  const value = parseJson(body);
  if (!isObject(value)) return undefined;
  const reply = field(value, 'reply');
  if (reply !== null && (typeof reply !== 'string' || reply === '')) {
    return undefined;
  }
  const action = field(value, 'action');
  if (action === undefined) return { reply };
  const kind = field(action, 'kind');
  if (kind === 'approve_consent') return { reply, action: { kind } };
  const url = field(action, 'url');
  if (kind === 'open_link' && typeof url === 'string') {
    return { reply, action: { kind, url } };
  }
  return undefined;
}

/** The persona could not be asked about a page, or did not answer. */
export class PersonaPageError extends Error {
  override readonly name = 'PersonaPageError';
}

export type PersonaPagePurpose =
  'login_fields' | 'consent_button' | 'signed_in';

export interface PersonaPageAnswers {
  readonly login_fields: {
    readonly login: number;
    readonly password: number;
    readonly submit: number;
  };
  readonly consent_button: { readonly node: number | null };
  readonly signed_in: Readonly<Record<string, unknown>>;
}

function isPositiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1;
}

/**
 * A page question (runtime LLD 3.3): the page's flattened tree, and what the
 * caller needs named on it -- the login's three fields, the button that
 * approves (or `null` when none exists), or whether the page is signed in.
 */
export async function askPersonaPage<P extends PersonaPagePurpose>(
  base: string,
  purpose: P,
  page: { readonly url: string; readonly nodes: readonly unknown[] },
): Promise<PersonaPageAnswers[P]> {
  let answer;
  try {
    answer = await requestText(`${base}/persona`, 'POST', {
      purpose,
      page: { url: page.url, nodes: page.nodes },
      ...(purpose === 'consent_button' ? { acceptsNullNode: true } : {}),
    });
  } catch (error: unknown) {
    // As for a question: Node's message names the address, never the path
    // that holds the token.
    if (error instanceof Error) {
      throw new PersonaPageError(
        `the persona could not be asked: ${error.message}`,
        { cause: error },
      );
    }
    throw error;
  }
  if (answer.status !== 200) {
    throw new PersonaPageError(
      `the persona answered ${String(answer.status)}: ${failureOf(answer.body)}`,
    );
  }
  const value = parseJson(answer.body);
  if (!isObject(value)) {
    throw new PersonaPageError(
      `the persona's ${purpose} answer must be a JSON object`,
    );
  }
  if (purpose === 'consent_button') {
    const node = field(value, 'node');
    if (node !== null && !isPositiveInt(node)) {
      throw new PersonaPageError(
        "the persona's consent_button answer must be { node: positive integer | null }",
      );
    }
    return { node } as PersonaPageAnswers[P];
  }
  if (purpose === 'login_fields') {
    const login = field(value, 'login');
    const password = field(value, 'password');
    const submit = field(value, 'submit');
    if (
      !isPositiveInt(login) ||
      !isPositiveInt(password) ||
      !isPositiveInt(submit)
    ) {
      throw new PersonaPageError(
        "the persona's login_fields answer must be { login, password, submit } positive integers",
      );
    }
    return { login, password, submit } as PersonaPageAnswers[P];
  }
  return value as PersonaPageAnswers[P];
}

/** The body as JSON, or `undefined` when it is not JSON. */
function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}
