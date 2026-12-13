'use client';
import { useId } from 'react';
import { Field, FieldLabel, FieldError } from '@agentrail/ui/components/field';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { aboutLabel } from '../../copy/tooltips';
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectGroup,
  SelectItem,
} from '@agentrail/ui/components/select';
export function PerformanceChoice({
  label,
  value,
  choices,
  onChange,
  error,
  disabled,
  tip,
}: {
  label: string;
  tip?: string;
  value: string;
  choices: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  error?: string | undefined;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel htmlFor={id} className="flex items-center gap-1">
        {label}
        {tip === undefined ? null : (
          <InfoTip label={aboutLabel(label)}>{tip}</InfoTip>
        )}
      </FieldLabel>
      <Select
        value={value}
        onValueChange={onChange}
        disabled={disabled ?? false}
      >
        <SelectTrigger
          id={id}
          aria-label={label}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-error` : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                {choice.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {error ? <FieldError id={`${id}-error`}>{error}</FieldError> : null}
    </Field>
  );
}
