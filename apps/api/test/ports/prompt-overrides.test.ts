import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * A deployment's prompt override, installed once at startup, is what every
 * reader of a question's model, version and wording sees. Each case loads
 * its own copy of the modules, so an installed override never reaches
 * another test file in the same worker.
 */

async function freshModules() {
  vi.resetModules();
  const port = await import('../../src/ports/prompt-overrides.js');
  const catalogue =
    await import('../../src/modules/simulation-judging/catalogue.js');
  const questions =
    await import('../../src/modules/simulation-judging/questions.js');
  const steps = await import('../../src/prompts/brand-vaults/steps.js');
  const finalChoice =
    await import('../../src/prompts/simulation-judging/final-choice.js');
  const jobDone =
    await import('../../src/prompts/simulation-judging/job-done.js');
  return { port, catalogue, questions, steps, finalChoice, jobDone };
}

const AZURE = { provider: 'azure', id: 'gpt-6.2-astra' } as const;

afterEach(() => {
  vi.resetModules();
});

describe('prompt overrides', () => {
  // Fails if a reader keeps the prompt file's constant instead of the
  // installed override: the stored version, the route and the coverage
  // version would then describe different tuples.
  it('moves the model, the stored versions and the wording together', async () => {
    const { port, catalogue, questions, steps, finalChoice, jobDone } =
      await freshModules();
    port.installPromptOverrides({
      models: { 'brand_vault.steps': { provider: 'azure', id: 'gpt-6-luna' } },
      judging: {
        final_choice: {
          calibratedFrom: finalChoice.VERSION,
          version: 6,
          model: AZURE,
          prompt: ({ system, user }) => ({
            system: `${system}\nCalibrated.`,
            user,
          }),
        },
        job_done: { calibratedFrom: jobDone.VERSION, version: 6, model: AZURE },
      },
    });

    expect({ ...steps.STEPS_MODEL }).toEqual({
      provider: 'azure',
      id: 'gpt-6-luna',
    });
    expect(catalogue.KIND_VERSIONS.final_choice).toBe(6);
    // The done judgement's version is the signal's and the outcome's.
    expect(catalogue.KIND_VERSIONS.signal).toBe(6);
    expect(catalogue.KIND_VERSIONS.outcome).toBe(6);
    expect(questions.routeOf('final_choice')).toBe('azure:gpt-6.2-astra');
    expect(questions.QUESTION_MODELS.job_done).toEqual(AZURE);
    const rendered = questions.renderQuestion(
      {
        kind: 'final_choice',
        input: {
          request: 'request',
          products: ['Mailer'],
          answer: {
            seq: 1,
            text: 'Use Mailer.',
            lines: [{ seq: 1, text: 'Use Mailer.' }],
          },
        },
        named: ['Mailer'],
      },
      '\u{E000}',
    );
    expect(rendered.system.endsWith('\nCalibrated.')).toBe(true);
  });

  // Fails if the baseline stops being OpenAI's own API, which every
  // self-hosted deployment reaches with its own key.
  it('asks OpenAI or Anthropic when nothing is installed', async () => {
    const { questions, steps } = await freshModules();
    expect(steps.STEPS_MODEL.provider).toBe('openai');
    for (const kind of [
      'final_choice',
      'reason_against',
      'claimed_outcome',
      'job_done',
    ] as const)
      expect(['openai', 'anthropic']).toContain(
        questions.QUESTION_MODELS[kind].provider,
      );
  });

  // Fails if an override can be installed after a reader has already used
  // the baseline: one process would store two tuples under one version.
  it('refuses an override installed after the first read', async () => {
    const { port, catalogue } = await freshModules();
    expect(catalogue.KIND_VERSIONS.final_choice).toBeGreaterThan(0);
    expect(() => {
      port.installPromptOverrides({});
    }).toThrow('installed before any prompt');
  });

  // Fails if Core's wording can move past an override without stopping the
  // deployment: its answers would be stored under the override's old version.
  it("stops on an override calibrated from another version of Core's prompt", async () => {
    const { port, catalogue, finalChoice } = await freshModules();
    port.installPromptOverrides({
      judging: {
        final_choice: {
          calibratedFrom: finalChoice.VERSION - 1,
          version: 6,
          model: AZURE,
        },
      },
    });
    expect(() => catalogue.KIND_VERSIONS.final_choice).toThrow(
      'calibrate it again',
    );
  });
});
