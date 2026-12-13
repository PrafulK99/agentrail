'use client';
import { useId } from 'react';
import {
  SIMULATION_SURFACES,
  simulationSurfaceSchema,
  type WorkflowContentView,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import {
  Field,
  FieldLabel,
  FieldGroup,
  FieldError,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import {
  RuleChoice,
  StepMatchFields,
  SignalFields,
  newMatch,
  newSignal,
} from './rule-fields';
import { definitionError, type DefinitionError } from './validation';
import { PreparationEditor } from './preparation-editor';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel } from '../../copy/tooltips';
import { workflowCopy as copy } from './copy';

type FactChoice = { id: string; label: string };
function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  const [item] = next.splice(from, 1);
  if (item !== undefined) next.splice(to, 0, item);
  return next;
}
function MoveControls({
  index,
  count,
  onMove,
}: {
  index: number;
  count: number;
  onMove: (to: number) => void;
}) {
  return (
    <div className="flex gap-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={index === 0}
        onClick={() => onMove(index - 1)}
      >
        {copy.moveUp}
      </Button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={index === count - 1}
        onClick={() => onMove(index + 1)}
      >
        {copy.moveDown}
      </Button>
    </div>
  );
}
function keyFor(kind: string) {
  return `${kind}-${crypto.randomUUID()}`;
}
export function ContentEditor({
  value,
  errors,
  onChange,
  facts,
  preparationOperations,
}: {
  value: WorkflowContentView;
  errors: readonly DefinitionError[];
  onChange: (value: WorkflowContentView) => void;
  facts: readonly FactChoice[];
  preparationOperations: readonly FactChoice[];
}) {
  const id = useId();
  function stepAt(index: number, step: WorkflowContentView['steps'][number]) {
    onChange({
      ...value,
      steps: value.steps.map((each, position) =>
        position === index ? step : each,
      ),
    });
  }
  function resultAt(
    index: number,
    result: WorkflowContentView['results'][number],
  ) {
    onChange({
      ...value,
      results: value.results.map((each, position) =>
        position === index ? result : each,
      ),
    });
  }
  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-4">
        <h3 className="font-medium">{copy.steps}</h3>
        {value.steps.map((step, index) => (
          <FieldGroup key={step.key} className="gap-4 rounded-lg border p-4">
            <MoveControls
              index={index}
              count={value.steps.length}
              onMove={(to) =>
                onChange({ ...value, steps: moved(value.steps, index, to) })
              }
            />
            <Field
              data-invalid={Boolean(
                definitionError(errors, `content.steps.${String(index)}.title`),
              )}
            >
              <FieldLabel htmlFor={`${id}-step-${String(index)}`}>
                {copy.stepTitle}
              </FieldLabel>
              <Input
                id={`${id}-step-${String(index)}`}
                aria-invalid={Boolean(
                  definitionError(
                    errors,
                    `content.steps.${String(index)}.title`,
                  ),
                )}
                aria-describedby={
                  definitionError(
                    errors,
                    `content.steps.${String(index)}.title`,
                  )
                    ? `${id}-step-${String(index)}-error`
                    : undefined
                }
                value={step.title}
                onChange={(event) =>
                  stepAt(index, { ...step, title: event.target.value })
                }
              />
              {definitionError(
                errors,
                `content.steps.${String(index)}.title`,
              ) ? (
                <FieldError id={`${id}-step-${String(index)}-error`}>
                  {copy.requiredName}
                </FieldError>
              ) : null}
            </Field>
            <Field>
              <div className="flex items-center gap-1">
                <FieldLabel>{copy.citations}</FieldLabel>
                <InfoTip label={aboutLabel(copy.citations)}>
                  {copy.citationsHint}
                </InfoTip>
              </div>
              {facts.map((fact) => (
                <label key={fact.id} className="flex items-start gap-2 text-xs">
                  <Checkbox
                    aria-invalid={Boolean(
                      definitionError(
                        errors,
                        `content.steps.${String(index)}.cites`,
                      ),
                    )}
                    aria-describedby={
                      definitionError(
                        errors,
                        `content.steps.${String(index)}.cites`,
                      )
                        ? `${id}-cites-${String(index)}-error`
                        : undefined
                    }
                    checked={step.cites.includes(fact.id)}
                    onCheckedChange={(checked) =>
                      stepAt(index, {
                        ...step,
                        cites:
                          checked === true
                            ? [...step.cites, fact.id]
                            : step.cites.filter((cite) => cite !== fact.id),
                      })
                    }
                  />
                  <span className="break-all">{fact.label}</span>
                </label>
              ))}
            </Field>
            {definitionError(errors, `content.steps.${String(index)}.cites`) ? (
              <FieldError id={`${id}-cites-${String(index)}-error`}>
                {copy.chooseCitation}
              </FieldError>
            ) : null}
            {step.alternatives.map((alternative, position) => (
              <FieldGroup
                key={alternative.key}
                className="gap-3 rounded-md border p-3"
              >
                <p className="text-sm font-medium">{copy.alternative}</p>
                <RuleChoice
                  label={copy.surface}
                  value={alternative.surface}
                  choices={SIMULATION_SURFACES.map((surface) => ({
                    value: surface,
                    label: copy.surfaces[surface],
                  }))}
                  onChange={(surface) =>
                    stepAt(index, {
                      ...step,
                      alternatives: step.alternatives.map((each, at) =>
                        at === position
                          ? {
                              ...each,
                              surface: simulationSurfaceSchema.parse(surface),
                            }
                          : each,
                      ),
                    })
                  }
                />
                <RuleChoice
                  label={copy.match}
                  value={alternative.match.kind}
                  choices={(
                    [
                      'request',
                      'package_install',
                      'command',
                      'mcp_call',
                      'browser',
                      'repo',
                    ] as const
                  ).map((kind) => ({
                    value: kind,
                    label: copy.evidenceTypes[kind],
                  }))}
                  onChange={(kind) =>
                    stepAt(index, {
                      ...step,
                      alternatives: step.alternatives.map((each, at) =>
                        at === position
                          ? { ...each, match: newMatch(kind) }
                          : each,
                      ),
                    })
                  }
                />
                <StepMatchFields
                  value={alternative.match}
                  onChange={(match) =>
                    stepAt(index, {
                      ...step,
                      alternatives: step.alternatives.map((each, at) =>
                        at === position ? { ...each, match } : each,
                      ),
                    })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    stepAt(index, {
                      ...step,
                      alternatives: step.alternatives.filter(
                        (_, at) => at !== position,
                      ),
                    })
                  }
                >
                  {copy.remove}
                </Button>
              </FieldGroup>
            ))}
            <div className="flex gap-2">
              <Button
                aria-invalid={Boolean(
                  definitionError(
                    errors,
                    `content.steps.${String(index)}.alternatives`,
                  ),
                )}
                aria-describedby={
                  definitionError(
                    errors,
                    `content.steps.${String(index)}.alternatives`,
                  )
                    ? `${id}-alternatives-${String(index)}-error`
                    : undefined
                }
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  stepAt(index, {
                    ...step,
                    alternatives: [
                      ...step.alternatives,
                      {
                        key: keyFor('way'),
                        surface: 'api',
                        match: newMatch('request'),
                      },
                    ],
                  })
                }
              >
                {copy.addAlternative}
              </Button>
              {definitionError(
                errors,
                `content.steps.${String(index)}.alternatives`,
              ) ? (
                <FieldError id={`${id}-alternatives-${String(index)}-error`}>
                  {definitionError(
                    errors,
                    `content.steps.${String(index)}.alternatives`,
                  )}
                </FieldError>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  onChange({
                    ...value,
                    steps: value.steps.filter(
                      (_, position) => position !== index,
                    ),
                  })
                }
              >
                {copy.remove}
              </Button>
            </div>
          </FieldGroup>
        ))}
        <Button
          aria-invalid={Boolean(definitionError(errors, `content.steps`))}
          aria-describedby={
            definitionError(errors, `content.steps`)
              ? `${id}-steps-error`
              : undefined
          }
          type="button"
          variant="secondary"
          size="sm"
          onClick={() =>
            onChange({
              ...value,
              steps: [
                ...value.steps,
                {
                  key: keyFor('step'),
                  title: '',
                  cites: [],
                  alternatives: [
                    {
                      key: keyFor('way'),
                      surface: 'api',
                      match: newMatch('request'),
                    },
                  ],
                },
              ],
            })
          }
        >
          {copy.addStep}
        </Button>
        {definitionError(errors, `content.steps`) ? (
          <FieldError id={`${id}-steps-error`}>
            {definitionError(errors, `content.steps`)}
          </FieldError>
        ) : null}
      </section>
      <section className="flex flex-col gap-4">
        <h3 className="font-medium">{copy.done}</h3>
        {value.results.map((result, index) => (
          <FieldGroup key={result.key} className="gap-4 rounded-lg border p-4">
            <Field
              data-invalid={Boolean(
                definitionError(
                  errors,
                  `content.results.${String(index)}.title`,
                ),
              )}
            >
              <FieldLabel htmlFor={`${id}-result-${String(index)}`}>
                {copy.resultTitle}
              </FieldLabel>
              <Input
                id={`${id}-result-${String(index)}`}
                aria-invalid={Boolean(
                  definitionError(
                    errors,
                    `content.results.${String(index)}.title`,
                  ),
                )}
                aria-describedby={
                  definitionError(
                    errors,
                    `content.results.${String(index)}.title`,
                  )
                    ? `${id}-result-${String(index)}-error`
                    : undefined
                }
                value={result.title}
                onChange={(event) =>
                  resultAt(index, { ...result, title: event.target.value })
                }
              />
              {definitionError(
                errors,
                `content.results.${String(index)}.title`,
              ) ? (
                <FieldError id={`${id}-result-${String(index)}-error`}>
                  {copy.requiredName}
                </FieldError>
              ) : null}
            </Field>
            <RuleChoice
              label={copy.confirms}
              error={definitionError(
                errors,
                `content.results.${String(index)}.confirms`,
              )}
              value={result.confirms ?? ''}
              choices={value.steps.map((step) => ({
                value: step.key,
                label: step.title || copy.stepTitle,
              }))}
              onChange={(confirms) => resultAt(index, { ...result, confirms })}
            />
            {result.signals.map((signal, position) => (
              <FieldGroup
                key={signal.key}
                className="gap-3 rounded-md border p-3"
              >
                <MoveControls
                  index={position}
                  count={result.signals.length}
                  onMove={(to) =>
                    resultAt(index, {
                      ...result,
                      signals: moved(result.signals, position, to),
                    })
                  }
                />
                <RuleChoice
                  label={copy.signal}
                  error={definitionError(
                    errors,
                    `content.results.${String(index)}.signals.${String(position)}`,
                  )}
                  value={signal.kind}
                  choices={(
                    [
                      'state_read',
                      'request',
                      'repo',
                      'command',
                      'judge',
                    ] as const
                  ).map((kind) => ({
                    value: kind,
                    label: copy.evidenceTypes[kind],
                  }))}
                  onChange={(kind) =>
                    resultAt(index, {
                      ...result,
                      signals: result.signals.map((each, at) =>
                        at === position ? newSignal(kind, each.key) : each,
                      ),
                    })
                  }
                />
                <SignalFields
                  value={signal}
                  assertionsError={definitionError(
                    errors,
                    `content.results.${String(index)}.signals.${String(position)}.assertions`,
                  )}
                  onChange={(next) =>
                    resultAt(index, {
                      ...result,
                      signals: result.signals.map((each, at) =>
                        at === position ? next : each,
                      ),
                    })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    resultAt(index, {
                      ...result,
                      signals: result.signals.filter(
                        (_, at) => at !== position,
                      ),
                    })
                  }
                >
                  {copy.remove}
                </Button>
              </FieldGroup>
            ))}
            <div className="flex gap-2">
              <Button
                aria-invalid={Boolean(
                  definitionError(
                    errors,
                    `content.results.${String(index)}.signals`,
                  ),
                )}
                aria-describedby={
                  definitionError(
                    errors,
                    `content.results.${String(index)}.signals`,
                  )
                    ? `${id}-signals-${String(index)}-error`
                    : undefined
                }
                type="button"
                variant="secondary"
                size="sm"
                onClick={() =>
                  resultAt(index, {
                    ...result,
                    signals: [
                      ...result.signals,
                      newSignal('request', keyFor('signal')),
                    ],
                  })
                }
              >
                {copy.addSignal}
              </Button>
              {definitionError(
                errors,
                `content.results.${String(index)}.signals`,
              ) ? (
                <FieldError id={`${id}-signals-${String(index)}-error`}>
                  {definitionError(
                    errors,
                    `content.results.${String(index)}.signals`,
                  )}
                </FieldError>
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  onChange({
                    ...value,
                    results: value.results.filter((_, at) => at !== index),
                  })
                }
              >
                {copy.remove}
              </Button>
            </div>
          </FieldGroup>
        ))}
        <Button
          aria-invalid={Boolean(definitionError(errors, `content.results`))}
          aria-describedby={
            definitionError(errors, `content.results`)
              ? `${id}-results-error`
              : undefined
          }
          type="button"
          variant="secondary"
          size="sm"
          onClick={() =>
            onChange({
              ...value,
              results: [
                ...value.results,
                {
                  key: keyFor('result'),
                  title: '',
                  confirms: value.steps[0]?.key ?? '',
                  signals: [newSignal('request', keyFor('signal'))],
                },
              ],
            })
          }
        >
          {copy.addResult}
        </Button>
        {definitionError(errors, `content.results`) ? (
          <FieldError id={`${id}-results-error`}>
            {definitionError(errors, `content.results`)}
          </FieldError>
        ) : null}
      </section>
      <PreparationEditor
        value={value}
        operations={preparationOperations}
        onChange={onChange}
      />
    </div>
  );
}
