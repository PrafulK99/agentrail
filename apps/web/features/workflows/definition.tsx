'use client';
import { useState } from 'react';
import { useLocationSearch } from '../../lib/url-state';
import {
  SIMULATION_SURFACES,
  type WorkflowContentView,
  type WorkflowDetail,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { MetaSeparator } from '@agentrail/ui/components/meta-separator';
import { EmptyState } from '@agentrail/ui/components/empty-state';
import { Input } from '@agentrail/ui/components/input';
import { toast } from '@agentrail/ui/components/sonner';
import { useUpdateWorkflow } from '../../api/workflows/mutations';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { useOrganization } from '../../lib/organization-context';
import { useReplaceSearchParams } from '../../lib/url-state';
import { withStepTitle } from './list-model';
import { workflowCopy as copy } from './copy';

export function WorkflowDefinition({ workflow }: { workflow: WorkflowDetail }) {
  const { role } = useOrganization();
  const version = workflow.versions.find(
    (item) => item.id === workflow.currentVersion?.id,
  );
  const params = useLocationSearch();
  const replace = useReplaceSearchParams();
  const openStep = params.get('step');
  if (!version) return <EmptyState title={copy.noDefinition} />;
  const start = copy.starts[version.productStart];
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h3 className="flex items-center gap-1 font-medium">
          {copy.idealSteps}
          <InfoTip label={copy.aboutIdealSteps}>{copy.idealStepsHint}</InfoTip>
          <InfoTip label={copy.aboutDefinition}>{copy.versionHint}</InfoTip>
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">{start}</p>
      </div>
      <ol className="flex flex-col overflow-hidden rounded-md border">
        {version.content.steps.map((step, index) => {
          const editing = openStep === String(index + 1);
          return (
            <li key={step.key} className="border-b p-3 last:border-b-0">
              {editing ? (
                <StepEditor
                  workflow={workflow}
                  versionId={version.id}
                  content={version.content}
                  stepKey={step.key}
                  onClose={() => replace({ step: undefined })}
                />
              ) : (
                <div className="flex items-start gap-3">
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-sm bg-muted font-mono text-xs">
                    {index + 1}
                  </span>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <h4 className="text-sm font-medium">{step.title}</h4>
                    <p className="text-xs text-muted-foreground">
                      {stepLine(step)}
                    </p>
                  </div>
                  {role === 'admin' ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => replace({ step: String(index + 1) })}
                    >
                      {copy.editStep}
                    </Button>
                  ) : null}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <section>
        <h3 className="flex items-center gap-1 font-medium">
          {copy.countsAsDone}
          <InfoTip label={copy.aboutCountsAsDone}>
            {copy.countsAsDoneHint}
          </InfoTip>
        </h3>
        <ul className="mt-3 flex flex-col gap-2">
          {version.content.results.map((result) => {
            const confirmed = version.content.steps.findIndex(
              (step) => step.key === result.confirms,
            );
            return (
              <li
                key={result.key}
                className="flex items-center justify-between gap-3 rounded-md bg-muted/40 px-3 py-2 text-sm"
              >
                <span>{result.title}</span>
                {confirmed >= 0 ? (
                  <span className="text-xs text-muted-foreground">
                    {copy.confirmsStep(confirmed + 1)}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

function stepLine(step: WorkflowContentView['steps'][number]) {
  const surfaces = [
    ...new Set(step.alternatives.map((way) => copy.surfaces[way.surface])),
  ];
  const first = step.alternatives[0];
  const match = first ? matchLine(first.match) : '';
  return (
    <span className="inline-flex flex-wrap items-center gap-x-1.5">
      {surfaces.map((surface, index) => (
        <span key={surface} className="inline-flex items-center gap-x-1.5">
          {index > 0 ? <MetaSeparator /> : null}
          {surface}
        </span>
      ))}
      {match === '' ? null : (
        <span className="inline-flex items-center gap-x-1.5">
          {surfaces.length > 0 ? <MetaSeparator /> : null}
          {match}
        </span>
      )}
    </span>
  );
}

function matchLine(
  match: WorkflowContentView['steps'][number]['alternatives'][number]['match'],
) {
  if (match.kind === 'request') return `${match.method} ${match.path}`;
  if (match.kind === 'command') return [match.binary, ...match.args].join(' ');
  if (match.kind === 'browser') return `${match.host}${match.path}`;
  if (match.kind === 'package_install') return match.package;
  if (match.kind === 'mcp_call') return `${match.server} ${match.tool}`;
  return match.file;
}

function StepEditor({
  workflow,
  versionId,
  content,
  stepKey,
  onClose,
}: {
  workflow: WorkflowDetail;
  versionId: string;
  content: WorkflowContentView;
  stepKey: string;
  onClose: () => void;
}) {
  const { role } = useOrganization();
  const update = useUpdateWorkflow();
  const step = content.steps.find((item) => item.key === stepKey);
  const alternative = step?.alternatives[0];
  const [title, setTitle] = useState(step?.title ?? '');
  const [surface, setSurface] = useState(alternative?.surface ?? 'api');
  const [line, setLine] = useState(
    alternative ? matchLine(alternative.match) : '',
  );
  const [invalid, setInvalid] = useState(false);
  if (!step) return null;
  const current = step;
  const version = workflow.versions.find((item) => item.id === versionId);
  if (!version) return null;
  const editing = version;
  function save() {
    if (role !== 'admin') return;
    const next = editedContent(content, current.key, title, surface, line);
    if (typeof next === 'string') {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    update.mutate(stepUpdate(workflow, editing, next), {
      onSuccess: () => {
        toast.success(copy.updated);
        onClose();
      },
    });
  }
  return (
    <StepEditorFields
      title={title}
      surface={surface}
      line={line}
      invalid={invalid}
      lineEditable={
        alternative?.match.kind === 'request' ||
        alternative?.match.kind === 'command'
      }
      admin={role === 'admin'}
      pending={update.isPending}
      error={update.error}
      onTitle={setTitle}
      onSurface={setSurface}
      onLine={(value) => {
        setLine(value);
        setInvalid(false);
      }}
      onClose={onClose}
      onSave={save}
    />
  );
}

function StepEditorFields({
  title,
  surface,
  line,
  invalid,
  lineEditable,
  admin,
  pending,
  error,
  onTitle,
  onSurface,
  onLine,
  onClose,
  onSave,
}: {
  title: string;
  surface: (typeof SIMULATION_SURFACES)[number];
  line: string;
  invalid: boolean;
  lineEditable: boolean;
  admin: boolean;
  pending: boolean;
  error: unknown;
  onTitle: (value: string) => void;
  onSurface: (value: (typeof SIMULATION_SURFACES)[number]) => void;
  onLine: (value: string) => void;
  onClose: () => void;
  onSave: () => void;
}) {
  return (
    <div className="flex flex-col gap-3">
      <label className="flex flex-col gap-1 text-sm">
        {copy.stepTitle}
        <Input
          value={title}
          onChange={(event) => onTitle(event.target.value)}
        />
      </label>
      <fieldset className="flex flex-col gap-2">
        <legend className="text-sm">{copy.howTheAgentDoesIt}</legend>
        <div className="flex flex-wrap gap-2">
          {SIMULATION_SURFACES.map((value) => (
            <Button
              key={value}
              type="button"
              size="sm"
              variant={surface === value ? 'primary' : 'outline'}
              onClick={() => onSurface(value)}
            >
              {copy.surfaces[value]}
            </Button>
          ))}
        </div>
      </fieldset>
      <label className="flex flex-col gap-1 text-sm">
        {copy.requestOrCommand}
        <Input
          value={line}
          aria-invalid={invalid}
          aria-describedby={invalid ? 'definition-line-error' : undefined}
          disabled={!lineEditable}
          onChange={(event) => onLine(event.target.value)}
        />
      </label>
      {invalid ? (
        <p
          id="definition-line-error"
          className="text-sm text-[var(--tone-error-ink)]"
        >
          {copy.requiredDefinitionField}
        </p>
      ) : null}
      {admin ? null : (
        <p className="text-xs text-muted-foreground">{copy.readOnly}</p>
      )}
      {error ? (
        <RequestError error={error} message={writeErrorMessage(error)} />
      ) : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          {copy.cancel}
        </Button>
        {admin ? (
          <Button
            type="button"
            size="sm"
            disabled={pending || title.trim() === ''}
            onClick={onSave}
          >
            {pending ? copy.saving : copy.saveAndRecheck}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const REQUEST_LINE = /^(GET|POST|PUT|PATCH|DELETE|HEAD)\s+(\S+)$/i;

function stepUpdate(
  workflow: WorkflowDetail,
  version: WorkflowDetail['versions'][number],
  content: WorkflowContentView,
) {
  return {
    workflowId: workflow.id,
    input: {
      title: workflow.title,
      productKey: workflow.productKey,
      brandVaultVersionId: version.brandVaultVersionId,
      starterRepositoryId: version.starterRepositoryId,
      productStart: version.productStart,
      browser: version.browser,
      content,
      baseVersionId: version.id,
    },
  };
}

function editedContent(
  content: WorkflowContentView,
  stepKey: string,
  title: string,
  surface: WorkflowContentView['steps'][number]['alternatives'][number]['surface'],
  line: string,
): WorkflowContentView | 'invalid' {
  const titled = withStepTitle(content, stepKey, title.trim());
  const steps: WorkflowContentView['steps'] = [];
  for (const step of titled.steps) {
    if (step.key !== stepKey) {
      steps.push(step);
      continue;
    }
    const [first, ...rest] = step.alternatives;
    if (!first) {
      steps.push(step);
      continue;
    }
    const match = editedMatch(first.match, line);
    if (match === 'invalid') return 'invalid';
    steps.push({
      ...step,
      alternatives: [{ ...first, surface, match }, ...rest],
    });
  }
  return { ...titled, steps };
}

function editedMatch(
  match: WorkflowContentView['steps'][number]['alternatives'][number]['match'],
  line: string,
): typeof match | 'invalid' {
  if (match.kind === 'request') {
    const parsed = REQUEST_LINE.exec(line.trim());
    if (!parsed?.[1] || !parsed[2]) return 'invalid';
    return { ...match, method: parsed[1].toUpperCase(), path: parsed[2] };
  }
  if (match.kind === 'command') {
    const [binary, ...args] = line.trim().split(/\s+/);
    if (!binary) return 'invalid';
    return { ...match, binary, args };
  }
  return match;
}
