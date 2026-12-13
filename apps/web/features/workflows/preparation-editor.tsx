'use client';
import { useId, useState } from 'react';
import { z } from 'zod';
import type { WorkflowContentView } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { Field, FieldLabel, FieldError } from '@agentrail/ui/components/field';
import { Textarea } from '@agentrail/ui/components/textarea';
import { RuleChoice } from './rule-fields';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel } from '../../copy/tooltips';
import { workflowCopy as copy } from './copy';
type JsonValue = Exclude<
  WorkflowContentView['seed'][number]['body'],
  undefined
>;
function RequestBody({
  value,
  onChange,
}: {
  value: JsonValue;
  onChange: (value: JsonValue) => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  return (
    <Field data-invalid={invalid}>
      <FieldLabel htmlFor={id}>{copy.fields.body}</FieldLabel>
      <Textarea
        id={id}
        value={draft ?? JSON.stringify(value, null, 2)}
        aria-invalid={invalid}
        aria-describedby={invalid ? `${id}-error` : undefined}
        className="font-mono text-xs"
        onChange={(event) => {
          const text = event.target.value;
          setDraft(text);
          try {
            const parsed = z.json().parse(JSON.parse(text));
            setInvalid(false);
            event.target.setCustomValidity('');
            onChange(parsed);
          } catch (error) {
            if (
              !(error instanceof SyntaxError) &&
              !(error instanceof z.ZodError)
            )
              throw error;
            setInvalid(true);
            event.target.setCustomValidity(copy.invalidJson);
          }
        }}
      />
      {invalid ? (
        <FieldError id={`${id}-error`}>{copy.invalidJson}</FieldError>
      ) : null}
    </Field>
  );
}
export function PreparationEditor({
  value,
  operations,
  onChange,
}: {
  value: WorkflowContentView;
  operations: readonly { id: string; label: string }[];
  onChange: (value: WorkflowContentView) => void;
}) {
  const id = useId();
  return (
    <section className="flex flex-col gap-4">
      <h3 className="font-medium">{copy.seed}</h3>
      <Field>
        <div className="flex items-center gap-1">
          <FieldLabel htmlFor={id}>{copy.claimKeys}</FieldLabel>
          <InfoTip label={aboutLabel(copy.claimKeys)}>
            {copy.claimKeysHint}
          </InfoTip>
        </div>
        <Textarea
          id={id}
          value={value.claimKeys.join('\n')}
          onChange={(event) =>
            onChange({
              ...value,
              claimKeys:
                event.target.value === '' ? [] : event.target.value.split('\n'),
            })
          }
        />
      </Field>
      {value.seed.map((seed, index) => (
        <div
          key={seed.key}
          className="flex flex-col gap-3 rounded-md border p-3"
        >
          <RuleChoice
            label={copy.fields.operation}
            value={seed.operation}
            choices={operations.map((fact) => ({
              value: fact.id,
              label: fact.label,
            }))}
            onChange={(operation) =>
              onChange({
                ...value,
                seed: value.seed.map((each, position) =>
                  position === index ? { ...each, operation } : each,
                ),
              })
            }
          />
          {seed.body !== undefined ? (
            <RequestBody
              value={seed.body}
              onChange={(body) =>
                onChange({
                  ...value,
                  seed: value.seed.map((each, position) =>
                    position === index ? { ...each, body } : each,
                  ),
                })
              }
            />
          ) : (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() =>
                onChange({
                  ...value,
                  seed: value.seed.map((each, position) =>
                    position === index ? { ...each, body: {} } : each,
                  ),
                })
              }
            >
              {copy.addBody}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              onChange({
                ...value,
                seed: value.seed.filter((_, position) => position !== index),
              })
            }
          >
            {copy.remove}
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        disabled={operations.length === 0}
        onClick={() => {
          const operation = operations[0];
          if (operation)
            onChange({
              ...value,
              seed: [
                ...value.seed,
                { key: `seed-${crypto.randomUUID()}`, operation: operation.id },
              ],
            });
        }}
      >
        {copy.addSeed}
      </Button>
    </section>
  );
}
