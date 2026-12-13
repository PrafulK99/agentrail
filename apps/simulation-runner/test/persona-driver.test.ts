import { simulationPersonaQuestionSchema } from '@agentrail/contracts';
import { describe, expect, it } from 'vitest';

import type {
  AgentAdapter,
  AgentQuestion,
  AgentSignal,
} from '../images/base/driver/agent-adapter.ts';
import { drive } from '../images/base/driver/driver.ts';
import type {
  PersonaAnswer,
  PersonaQuestion,
} from '../images/base/driver/persona-client.ts';

/**
 * The loop every run image runs: the agent's lines relayed, its questions
 * asked of the persona, the reply delivered into the same session, and the
 * persona's answers recorded on the stream between the agent's own events.
 */

/** An agent that does `signals` in order, and ends with `status`. */
function standInAdapter(signals: readonly AgentSignal[], status: number) {
  const delivered: [string, AgentQuestion][] = [];
  let ended = 0;
  const adapter: AgentAdapter = {
    start: () => undefined,
    // eslint-disable-next-line @typescript-eslint/require-await -- an async iterable of fixed signals
    async *events() {
      yield* signals;
    },
    deliver(reply, to) {
      delivered.push([reply, to]);
    },
    end() {
      ended += 1;
      return Promise.resolve(status);
    },
  };
  return { adapter, delivered, ended: () => ended };
}

/** A persona that gives `answers` in order, and keeps what it was asked. */
function standInPersona(answers: readonly PersonaAnswer[]) {
  const asked: PersonaQuestion[] = [];
  return {
    asked,
    ask: (question: PersonaQuestion) => {
      asked.push(question);
      const answer = answers[asked.length - 1];
      if (answer === undefined) throw new Error('asked more than expected');
      return Promise.resolve(answer);
    },
  };
}

/** For a run whose persona gives no action. */
const noAction = (): Promise<string> =>
  Promise.reject(new Error('no action was expected'));

describe('driving an agent', () => {
  it('delivers a reply into the live session, and ends the agent when the persona says it is not waiting', async () => {
    const question: AgentQuestion = {
      kind: 'asked',
      via: 'tool',
      text: 'Which database?',
      options: [{ label: 'SQLite' }],
    };
    const { adapter, delivered, ended } = standInAdapter(
      [
        { kind: 'output', line: '{"n":1}' },
        question,
        { kind: 'output', line: '{"n":2}' },
        { kind: 'turn-ended', text: 'Done. Anything else?' },
        // What the agent prints as it is ended is still the agent's.
        { kind: 'output', line: '{"n":3}' },
      ],
      3,
    );
    const persona = standInPersona([
      { kind: 'reply', reply: 'SQLite.' },
      { kind: 'reply', reply: null },
    ]);
    const written: string[] = [];

    const status = await drive({
      adapter,
      ask: persona.ask,
      act: noAction,
      prompt: 'the prompt',
      write: (line) => written.push(line),
    });

    expect(written).toEqual([
      '{"n":1}',
      '{"type":"argus.persona","persona":"default","via":"tool","asked":"Which database?","reply":"SQLite."}',
      '{"n":2}',
      '{"type":"argus.persona","persona":"default","via":"turn","asked":"Done. Anything else?","reply":null}',
      '{"n":3}',
    ]);
    expect(persona.asked).toEqual([
      {
        via: 'tool',
        agentText: 'Which database?',
        options: [{ label: 'SQLite' }],
      },
      {
        via: 'turn',
        agentText: 'Done. Anything else?',
        options: [],
        earlier: [{ asked: 'Which database?', reply: 'SQLite.' }],
      },
    ]);
    expect(delivered).toEqual([['SQLite.', question]]);
    expect(ended()).toBe(1);
    // The agent's own status: ended after its last turn is finishing.
    expect(status).toBe(3);
  });

  it('relays what the agent prints while a question is still with the persona', async () => {
    const { adapter } = standInAdapter(
      [
        { kind: 'asked', via: 'tool', text: 'Which database?', options: [] },
        { kind: 'output', line: '{"still":"working"}' },
      ],
      0,
    );
    let answer: (reply: PersonaAnswer) => void = () => undefined;
    const written: string[] = [];
    let writtenWhenAnswered: string[] = [];

    const status = drive({
      adapter,
      ask: () =>
        new Promise<PersonaAnswer>((resolve) => {
          answer = resolve;
        }),
      act: noAction,
      prompt: 'the prompt',
      write: (line) => written.push(line),
    });
    // The runner stamps each line with when it arrived: it must not wait on
    // the persona.
    await new Promise((resolve) => setImmediate(resolve));
    writtenWhenAnswered = [...written];
    answer({ kind: 'reply', reply: null });
    await status;

    expect(writtenWhenAnswered).toEqual(['{"still":"working"}']);
  });

  it('ends a run finished, saying why, when the persona could not answer', async () => {
    const { adapter, delivered, ended } = standInAdapter(
      [{ kind: 'asked', via: 'sleep', text: 'React or Vue?', options: [] }],
      1,
    );
    const persona = standInPersona([
      { kind: 'failed', reason: 'the persona answered 502: no model' },
    ]);
    const written: string[] = [];

    const status = await drive({
      adapter,
      ask: persona.ask,
      act: noAction,
      prompt: 'the prompt',
      write: (line) => written.push(line),
    });

    expect(written).toEqual([
      '{"type":"argus.persona","persona":"default","via":"sleep","asked":"React or Vue?","reply":null,"failed":"the persona answered 502: no model"}',
    ]);
    expect(delivered).toEqual([]);
    expect(ended()).toBe(1);
    expect(status).toBe(0);
  });

  // Fails if someone delivers the persona's words before its action is done
  // (the agent would read "Done." with the link not yet open), or drops the
  // action's line from the stream.
  it('does the simulated user’s action before the words reach the agent, and writes its line', async () => {
    const question: AgentQuestion = {
      kind: 'asked',
      via: 'tool',
      text: 'Open the sign-up link I sent and tell me when you are in.',
      options: [],
    };
    const order: string[] = [];
    const { adapter } = standInAdapter([question], 0);
    const delivering = adapter.deliver.bind(adapter);
    adapter.deliver = (reply, to) => {
      order.push(`delivered ${reply}`);
      return delivering(reply, to);
    };
    const persona = standInPersona([
      {
        kind: 'reply',
        reply: 'Done.',
        action: {
          kind: 'open_link',
          url: 'https://app.ledgerline.test/signup',
        },
      },
    ]);
    const written: string[] = [];

    await drive({
      adapter,
      ask: persona.ask,
      act: (action, message) => {
        order.push(`acted ${action.kind}`);
        return Promise.resolve(
          JSON.stringify({
            type: 'argus.simulated-user',
            action: action.kind,
            message,
          }),
        );
      },
      prompt: 'the prompt',
      write: (line) => written.push(line),
    });

    expect(order).toEqual(['acted open_link', 'delivered Done.']);
    expect(written).toEqual([
      '{"type":"argus.persona","persona":"default","via":"tool","asked":"Open the sign-up link I sent and tell me when you are in.","reply":"Done."}',
      '{"type":"argus.simulated-user","action":"open_link","message":"Done."}',
    ]);
  });

  it('does not ask about a turn in which the agent said nothing', async () => {
    const { adapter, ended } = standInAdapter(
      [{ kind: 'turn-ended', text: '  \n' }],
      0,
    );
    const persona = standInPersona([]);

    const status = await drive({
      adapter,
      ask: persona.ask,
      act: noAction,
      prompt: 'the prompt',
      write: () => undefined,
    });

    expect(persona.asked).toEqual([]);
    expect(ended()).toBe(1);
    expect(status).toBe(0);
  });

  // Fails if someone stops sending the persona what it already answered:
  // it keeps no record of its own, and without it the persona answered an
  // agent that had stopped on a key it had already been told was missing,
  // until the run's time ran out (prod, 2026-11-19: 654 of 735 answers in
  // the failed readiness runs came in such loops). Fails too if the
  // driver's limit or shape moves without the contract's, which the API
  // reads strictly: every question past the limit would be refused.
  it('sends the last three exchanges with each question, oldest first', async () => {
    const turn = (text: string): AgentSignal => ({ kind: 'turn-ended', text });
    const { adapter } = standInAdapter(
      [turn('one'), turn('two'), turn('three'), turn('four'), turn('five')],
      0,
    );
    const persona = standInPersona([
      { kind: 'reply', reply: 'r1' },
      { kind: 'reply', reply: 'r2' },
      { kind: 'reply', reply: 'r3' },
      { kind: 'reply', reply: 'r4' },
      { kind: 'reply', reply: null },
    ]);

    await drive({
      adapter,
      ask: persona.ask,
      act: noAction,
      prompt: 'the prompt',
      write: () => undefined,
    });

    expect(persona.asked.map(({ earlier }) => earlier)).toEqual([
      undefined,
      [{ asked: 'one', reply: 'r1' }],
      [
        { asked: 'one', reply: 'r1' },
        { asked: 'two', reply: 'r2' },
      ],
      [
        { asked: 'one', reply: 'r1' },
        { asked: 'two', reply: 'r2' },
        { asked: 'three', reply: 'r3' },
      ],
      [
        { asked: 'two', reply: 'r2' },
        { asked: 'three', reply: 'r3' },
        { asked: 'four', reply: 'r4' },
      ],
    ]);
    for (const question of persona.asked)
      expect(simulationPersonaQuestionSchema.safeParse(question).success).toBe(
        true,
      );
  });
});
