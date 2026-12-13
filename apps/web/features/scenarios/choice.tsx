'use client';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { NamedChoiceLabel } from '../../components/named-logo';
import { scenarioCopy as copy } from './copy';
export function ScenarioChoice({
  id,
  value,
  onChange,
  options,
  disabled = false,
  invalid = false,
  describedBy,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string; domain?: string }[];
  disabled?: boolean;
  invalid?: boolean;
  describedBy?: string | undefined;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger
        id={id}
        aria-invalid={invalid}
        aria-describedby={describedBy}
      >
        <SelectValue placeholder={copy.choose} />
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <NamedChoiceLabel name={option.label} domain={option.domain} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
