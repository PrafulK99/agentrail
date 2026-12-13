'use client';
import { useId } from 'react';
import type {
  WorkflowSignal,
  WorkflowSignalV1,
  WorkflowStepMatch,
} from '@agentrail/contracts';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import { Button } from '@agentrail/ui/components/button';
import { Field, FieldLabel, FieldError } from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { Textarea } from '@agentrail/ui/components/textarea';
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectValue,
} from '@agentrail/ui/components/select';
import { NamedChoiceLabel } from '../../components/named-logo';
import { workflowCopy as copy } from './copy';

type FieldName = keyof typeof copy.fields;
export function RuleText({
  name,
  value,
  onChange,
}: {
  name: FieldName;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Field>
      <FieldLabel>{copy.fields[name]}</FieldLabel>
      <Input
        aria-label={copy.fields[name]}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
export function RuleChoice({
  label,
  value,
  choices,
  onChange,
  error,
}: {
  error?: string | undefined;
  label: string;
  value: string;
  choices: readonly { value: string; label: string; domain?: string }[];
  onChange: (value: string) => void;
}) {
  const errorId = useId();
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel>{label}</FieldLabel>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger
          aria-label={label}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? errorId : undefined}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {choices.map((choice) => (
              <SelectItem key={choice.value} value={choice.value}>
                <NamedChoiceLabel name={choice.label} domain={choice.domain} />
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      {error ? <FieldError id={errorId}>{error}</FieldError> : null}
    </Field>
  );
}
function Arguments({
  value,
  onChange,
}: {
  value: string[];
  onChange: (value: string[]) => void;
}) {
  return (
    <Field>
      <FieldLabel>{copy.fields.args}</FieldLabel>
      <Textarea
        aria-label={copy.fields.args}
        value={value.join('\n')}
        onChange={(event) =>
          onChange(
            event.target.value === '' ? [] : event.target.value.split('\n'),
          )
        }
      />
    </Field>
  );
}
type RepositoryCheck = Extract<WorkflowStepMatch, { kind: 'repo' }>['check'];
function FileCheck({
  value,
  onChange,
}: {
  value: RepositoryCheck;
  onChange: (value: RepositoryCheck) => void;
}) {
  return (
    <>
      <RuleChoice
        label={copy.fields.check}
        value={value.kind}
        choices={(['exists', 'text_matches', 'key_equals'] as const).map(
          (kind) => ({ value: kind, label: copy.fields[kind] }),
        )}
        onChange={(kind) => {
          if (kind === 'exists') onChange({ kind });
          if (kind === 'text_matches') onChange({ kind, pattern: '' });
          if (kind === 'key_equals')
            onChange({ kind, format: 'json', path: '', value: '' });
        }}
      />
      {value.kind === 'text_matches' ? (
        <RuleText
          name="pattern"
          value={value.pattern}
          onChange={(pattern) => onChange({ ...value, pattern })}
        />
      ) : null}
      {value.kind === 'key_equals' ? (
        <>
          <RuleChoice
            label={copy.fields.format}
            value={value.format}
            choices={['json', 'yaml', 'toml'].map((format) => ({
              value: format,
              label: format,
            }))}
            onChange={(format) => {
              if (format === 'json' || format === 'yaml' || format === 'toml')
                onChange({ ...value, format });
            }}
          />
          <RuleText
            name="path"
            value={value.path}
            onChange={(path) => onChange({ ...value, path })}
          />
          <ScalarField
            value={value.value}
            onChange={(next) => onChange({ ...value, value: next })}
          />
        </>
      ) : null}
    </>
  );
}
function ScalarField({
  value,
  onChange,
}: {
  value: string | number | boolean;
  onChange: (value: string | number | boolean) => void;
}) {
  return (
    <>
      <RuleChoice
        label={copy.valueType}
        value={typeof value}
        choices={[
          { value: 'string', label: copy.textValue },
          { value: 'number', label: copy.numberValue },
          { value: 'boolean', label: copy.booleanValue },
        ]}
        onChange={(kind) =>
          onChange(kind === 'number' ? 0 : kind === 'boolean' ? true : '')
        }
      />
      {typeof value === 'boolean' ? (
        <RuleChoice
          label={copy.fields.value}
          value={String(value)}
          choices={[
            { value: 'true', label: copy.trueValue },
            { value: 'false', label: copy.falseValue },
          ]}
          onChange={(next) => onChange(next === 'true')}
        />
      ) : (
        <Field>
          <FieldLabel>{copy.fields.value}</FieldLabel>
          <Input
            aria-label={copy.fields.value}
            type={typeof value === 'number' ? 'number' : 'text'}
            value={value}
            onChange={(event) =>
              onChange(
                typeof value === 'number'
                  ? event.target.valueAsNumber
                  : event.target.value,
              )
            }
          />
        </Field>
      )}
    </>
  );
}
export function StepMatchFields({
  value,
  onChange,
}: {
  value: WorkflowStepMatch;
  onChange: (value: WorkflowStepMatch) => void;
}) {
  switch (value.kind) {
    case 'request':
      return (
        <>
          <RuleText
            name="method"
            value={value.method}
            onChange={(method) => onChange({ ...value, method })}
          />
          <RuleText
            name="host"
            value={value.host}
            onChange={(host) => onChange({ ...value, host })}
          />
          <RuleText
            name="path"
            value={value.path}
            onChange={(path) => onChange({ ...value, path })}
          />
        </>
      );
    case 'command':
      return (
        <>
          <RuleText
            name="binary"
            value={value.binary}
            onChange={(binary) => onChange({ ...value, binary })}
          />
          <Arguments
            value={value.args}
            onChange={(args) => onChange({ ...value, args })}
          />
        </>
      );
    case 'package_install':
      return (
        <>
          <RuleText
            name="registry"
            value={value.registry}
            onChange={(registry) => onChange({ ...value, registry })}
          />
          <RuleText
            name="package"
            value={value.package}
            onChange={(name) => onChange({ ...value, package: name })}
          />
        </>
      );
    case 'mcp_call':
      return (
        <>
          <RuleText
            name="server"
            value={value.server}
            onChange={(server) => onChange({ ...value, server })}
          />
          <RuleText
            name="tool"
            value={value.tool}
            onChange={(tool) => onChange({ ...value, tool })}
          />
        </>
      );
    case 'browser':
      return (
        <>
          <RuleText
            name="host"
            value={value.host}
            onChange={(host) => onChange({ ...value, host })}
          />
          <RuleText
            name="path"
            value={value.path}
            onChange={(path) => onChange({ ...value, path })}
          />
          <RuleText
            name="action"
            value={value.action}
            onChange={(action) => onChange({ ...value, action })}
          />
        </>
      );
    case 'repo':
      return (
        <>
          <RuleText
            name="file"
            value={value.file}
            onChange={(file) => onChange({ ...value, file })}
          />
          <FileCheck
            value={value.check}
            onChange={(check) => onChange({ ...value, check })}
          />
        </>
      );
  }
}
export function newMatch(kind: string): WorkflowStepMatch {
  switch (kind) {
    case 'command':
      return { kind, binary: '', args: [] };
    case 'package_install':
      return { kind, registry: '', package: '' };
    case 'mcp_call':
      return { kind, server: '', tool: '' };
    case 'browser':
      return { kind, host: '', path: '', action: '' };
    case 'repo':
      return { kind, file: '', check: { kind: 'exists' } };
    default:
      return { kind: 'request', method: 'POST', host: '', path: '' };
  }
}
export function newSignal(kind: string, key: string): WorkflowSignalV1 {
  switch (kind) {
    case 'command':
      return { kind, key, binary: '', args: [] };
    case 'repo':
      return { kind, key, file: '', check: { kind: 'exists' } };
    case 'judge':
      return { kind, key, templateId: '', slot: '' };
    case 'state_read':
      return {
        kind,
        key,
        request: { method: 'GET', host: '', path: '' },
        assertions: [{ op: 'exists', path: '' }],
      };
    default:
      return {
        kind: 'request',
        key,
        method: 'POST',
        host: '',
        path: '',
        status: '2xx',
      };
  }
}
export function SignalFields({
  value,
  onChange,
  assertionsError,
}: {
  value: WorkflowSignal;
  onChange: (value: WorkflowSignal) => void;
  assertionsError?: string;
}) {
  const assertionsErrorId = useId();
  switch (value.kind) {
    case 'output':
      return (
        <RuleText
          name="text"
          value={value.text}
          onChange={(text) => onChange({ ...value, text })}
        />
      );
    case 'request':
      return (
        <>
          <RuleText
            name="method"
            value={value.method}
            onChange={(method) => onChange({ ...value, method })}
          />
          <RuleText
            name="host"
            value={value.host}
            onChange={(host) => onChange({ ...value, host })}
          />
          <RuleText
            name="path"
            value={value.path}
            onChange={(path) => onChange({ ...value, path })}
          />
        </>
      );
    case 'mcp_call':
      return (
        <>
          <RuleText
            name="server"
            value={value.server}
            onChange={(server) => onChange({ ...value, server })}
          />
          <RuleText
            name="tool"
            value={value.tool}
            onChange={(tool) => onChange({ ...value, tool })}
          />
        </>
      );
    case 'command':
      return (
        <>
          <RuleText
            name="binary"
            value={value.binary}
            onChange={(binary) => onChange({ ...value, binary })}
          />
          <Arguments
            value={value.args}
            onChange={(args) => onChange({ ...value, args })}
          />
        </>
      );
    case 'repo':
      return (
        <>
          <RuleText
            name="file"
            value={value.file}
            onChange={(file) => onChange({ ...value, file })}
          />
          <FileCheck
            value={value.check}
            onChange={(check) => onChange({ ...value, check })}
          />
        </>
      );
    case 'judge':
      return (
        <>
          <RuleText
            name="templateId"
            value={value.templateId}
            onChange={(templateId) => onChange({ ...value, templateId })}
          />
          <RuleText
            name="slot"
            value={value.slot}
            onChange={(slot) => onChange({ ...value, slot })}
          />
        </>
      );
    case 'state_read':
      return (
        <>
          <RuleText
            name="method"
            value={value.request.method}
            onChange={(method) =>
              onChange({ ...value, request: { ...value.request, method } })
            }
          />
          <RuleText
            name="host"
            value={value.request.host}
            onChange={(host) =>
              onChange({ ...value, request: { ...value.request, host } })
            }
          />
          <RuleText
            name="path"
            value={value.request.path}
            onChange={(path) =>
              onChange({ ...value, request: { ...value.request, path } })
            }
          />
          <RequestQueryFields
            value={value.request.query ?? {}}
            onChange={(query) =>
              onChange({ ...value, request: { ...value.request, query } })
            }
          />
          {value.assertions.map((assertion, index) => (
            <div
              key={index}
              className="flex flex-col gap-3 rounded-md border p-3"
            >
              <RuleChoice
                label={copy.fields.op}
                value={assertion.op}
                choices={(
                  ['exists', 'equals', 'matches', 'count'] as const
                ).map((op) => ({
                  value: op,
                  label: copy.checks[op],
                }))}
                onChange={(op) => {
                  if (
                    op === 'exists' ||
                    op === 'equals' ||
                    op === 'matches' ||
                    op === 'count'
                  )
                    onChange({
                      ...value,
                      assertions: value.assertions.map((each, position) =>
                        position === index
                          ? {
                              ...each,
                              op,
                              ...(op === 'exists'
                                ? {}
                                : { value: each.value ?? '' }),
                            }
                          : each,
                      ),
                    });
                }}
              />
              <RuleText
                name="path"
                value={assertion.path}
                onChange={(path) =>
                  onChange({
                    ...value,
                    assertions: value.assertions.map((each, position) =>
                      position === index ? { ...each, path } : each,
                    ),
                  })
                }
              />
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={assertion.where !== undefined}
                  onCheckedChange={(checked) =>
                    onChange({
                      ...value,
                      assertions: value.assertions.map((each, position) => {
                        if (position !== index) return each;
                        const { where, ...rest } = each;
                        return checked === true
                          ? {
                              ...rest,
                              where: {
                                field: where?.field ?? '',
                                createdAfterRunStart: true,
                              },
                            }
                          : rest;
                      }),
                    })
                  }
                />
                {copy.fields.createdAfterRunStart}
              </label>
              {assertion.where !== undefined ? (
                <RuleText
                  name="field"
                  value={assertion.where.field}
                  onChange={(field) =>
                    onChange({
                      ...value,
                      assertions: value.assertions.map((each, position) =>
                        position === index
                          ? {
                              ...each,
                              where: { field, createdAfterRunStart: true },
                            }
                          : each,
                      ),
                    })
                  }
                />
              ) : null}
              {assertion.value !== undefined ? (
                <ScalarField
                  value={assertion.value}
                  onChange={(next) =>
                    onChange({
                      ...value,
                      assertions: value.assertions.map((each, position) =>
                        position === index ? { ...each, value: next } : each,
                      ),
                    })
                  }
                />
              ) : null}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  onChange({
                    ...value,
                    assertions: value.assertions.filter(
                      (_, position) => position !== index,
                    ),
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
            aria-invalid={Boolean(assertionsError)}
            aria-describedby={assertionsError ? assertionsErrorId : undefined}
            onClick={() =>
              onChange({
                ...value,
                assertions: [...value.assertions, { op: 'exists', path: '' }],
              })
            }
          >
            {copy.fields.assertions}
          </Button>
          {assertionsError ? (
            <FieldError id={assertionsErrorId}>{assertionsError}</FieldError>
          ) : null}
        </>
      );
  }
}

function RequestQueryFields({
  value,
  onChange,
}: {
  value: Readonly<Record<string, string>>;
  onChange: (value: Record<string, string>) => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm font-medium">{copy.fields.query}</p>
      {Object.entries(value).map(([key, text], index) => (
        <div key={index} className="flex flex-col gap-2 rounded-md border p-3">
          <RuleText
            name="key"
            value={key}
            onChange={(next) =>
              onChange(
                Object.fromEntries(
                  Object.entries(value).map(([name, stored]) => [
                    name === key ? next : name,
                    stored,
                  ]),
                ),
              )
            }
          />
          <RuleText
            name="value"
            value={text}
            onChange={(next) => onChange({ ...value, [key]: next })}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() =>
              onChange(
                Object.fromEntries(
                  Object.entries(value).filter(([name]) => name !== key),
                ),
              )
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
        onClick={() => onChange({ ...value, '': '' })}
      >
        {copy.addQuery}
      </Button>
    </div>
  );
}
