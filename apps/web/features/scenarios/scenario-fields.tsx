'use client';
import { groupBySurface } from '../workflows/list-model';
import { surfaceName } from '../workflows/workspace-list';
import { Controller, useWatch, type UseFormReturn } from 'react-hook-form';
import {
  SCENARIO_KINDS,
  SIMULATION_SURFACES,
  type ScenarioWriteRequest,
  type ScenarioOptions,
  type Topic,
  type Tag,
} from '@agentrail/contracts';
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Textarea } from '@agentrail/ui/components/textarea';
import { Input } from '@agentrail/ui/components/input';
import { Checkbox } from '@agentrail/ui/components/checkbox';
import { Switch } from '@agentrail/ui/components/switch';
import { ScenarioModelPicker } from './model-picker';
import { ScenarioChoice } from './choice';
import { TagSelect } from './tag-select';
import { scenarioCopy as copy } from './copy';
const NO_WORKFLOW = 'none';
const ANY_SURFACE = 'any';
const STARTER_AUTO = '__auto__';
const STARTER_EMPTY = '__empty__';

function fieldMessage(
  error: { type: string; message?: string } | undefined,
  required: string,
  tooLong?: string,
) {
  if (!error) return undefined;
  if (tooLong && error.type === 'too_big') return tooLong;
  if (error.type === 'custom' && error.message) return error.message;
  return required;
}
export function ScenarioFields({
  form,
  options,
  topics,
  tags,
  fieldsDisabled,
}: {
  form: UseFormReturn<ScenarioWriteRequest>;
  options: ScenarioOptions;
  topics: readonly Topic[];
  tags: readonly Tag[];
  fieldsDisabled: boolean;
}) {
  const { control } = form;
  const product = useWatch({ control, name: 'productKey' });
  const workflowId = useWatch({ control, name: 'workflowId' });
  const kind = useWatch({ control, name: 'kind' });
  const starterMode = useWatch({ control, name: 'starterMode' });
  const starterRepositoryId = useWatch({
    control,
    name: 'starterRepositoryId',
  });
  const errors = form.formState.errors;
  const askError = fieldMessage(errors.ask, copy.askRequired, copy.askTooLong);
  const productError = fieldMessage(errors.productKey, copy.productRequired);
  const topicError = fieldMessage(errors.topicId, copy.topicRequired);
  const personaError = fieldMessage(errors.persona, copy.personaBlank);
  const judgeError = fieldMessage(
    errors.judgeInstructions,
    copy.judgeInstructionsTooLong,
    copy.judgeInstructionsTooLong,
  );
  const competitorError = fieldMessage(
    errors.competitorKey,
    copy.competitorRequired,
  );
  const starterValue =
    starterMode === 'selected' && starterRepositoryId
      ? starterRepositoryId
      : starterMode === 'empty'
        ? STARTER_EMPTY
        : STARTER_AUTO;
  return (
    <FieldGroup>
      <Field data-invalid={Boolean(askError)}>
        <FieldLabel htmlFor="scenario-ask">{copy.ask}</FieldLabel>
        <Textarea
          id="scenario-ask"
          rows={4}
          placeholder={copy.askPlaceholder}
          disabled={fieldsDisabled}
          aria-invalid={Boolean(askError)}
          aria-describedby={askError ? 'scenario-ask-error' : undefined}
          {...form.register('ask')}
        />
        {askError ? (
          <FieldError id="scenario-ask-error">{askError}</FieldError>
        ) : null}
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field data-invalid={Boolean(productError)}>
          <FieldLabel htmlFor="scenario-product">{copy.product}</FieldLabel>
          <Controller
            control={control}
            name="productKey"
            render={({ field }) => (
              <ScenarioChoice
                id="scenario-product"
                value={field.value}
                invalid={Boolean(productError)}
                describedBy={
                  productError ? 'scenario-product-error' : undefined
                }
                disabled={fieldsDisabled}
                onChange={(value) => {
                  field.onChange(value);
                  form.setValue('workflowId', null, {
                    shouldDirty: true,
                  });
                }}
                options={options.products.map((p) => ({
                  value: p.key,
                  label: p.name,
                  domain: p.key,
                }))}
              />
            )}
          />
          {productError ? (
            <FieldError id="scenario-product-error">{productError}</FieldError>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor="scenario-kind">{copy.kind}</FieldLabel>
          <Controller
            control={control}
            name="kind"
            render={({ field }) => (
              <ScenarioChoice
                id="scenario-kind"
                value={field.value}
                disabled={fieldsDisabled}
                onChange={(v) => {
                  field.onChange(v);
                  form.setValue('competitorKey', null, {
                    shouldDirty: true,
                  });
                }}
                options={SCENARIO_KINDS.map((k) => ({
                  value: k,
                  label: copy.kinds[k],
                }))}
              />
            )}
          />
        </Field>
        <Field data-invalid={Boolean(topicError)}>
          <FieldLabel htmlFor="scenario-topic">{copy.topic}</FieldLabel>
          <Controller
            control={control}
            name="topicId"
            render={({ field }) => (
              <ScenarioChoice
                id="scenario-topic"
                value={field.value}
                invalid={Boolean(topicError)}
                describedBy={topicError ? 'scenario-topic-error' : undefined}
                disabled={fieldsDisabled}
                onChange={field.onChange}
                options={topics.map((t) => ({
                  value: t.id,
                  label: t.name,
                }))}
              />
            )}
          />
          {topicError ? (
            <FieldError id="scenario-topic-error">{topicError}</FieldError>
          ) : null}
        </Field>
        {kind === 'head_to_head' ? (
          <Field data-invalid={Boolean(competitorError)}>
            <FieldLabel htmlFor="scenario-competitor">
              {copy.competitor}
            </FieldLabel>
            <Controller
              control={control}
              name="competitorKey"
              render={({ field }) => (
                <ScenarioChoice
                  id="scenario-competitor"
                  value={field.value ?? ''}
                  invalid={Boolean(competitorError)}
                  describedBy={
                    competitorError ? 'scenario-competitor-error' : undefined
                  }
                  disabled={fieldsDisabled}
                  onChange={field.onChange}
                  options={options.competitors.map((c) => ({
                    value: c.key,
                    label: c.name,
                    domain: c.key,
                  }))}
                />
              )}
            />
            {competitorError ? (
              <FieldError id="scenario-competitor-error">
                {competitorError}
              </FieldError>
            ) : null}
          </Field>
        ) : null}
      </div>
      <Field>
        <FieldLabel htmlFor="scenario-workflow">{copy.workflow}</FieldLabel>
        <Controller
          control={control}
          name="workflowId"
          render={({ field }) => (
            <ScenarioChoice
              id="scenario-workflow"
              value={field.value ?? NO_WORKFLOW}
              disabled={fieldsDisabled}
              onChange={(v) => {
                const next = v === NO_WORKFLOW ? null : v;
                field.onChange(next);
                if (next !== null) {
                  form.setValue('surface', null, { shouldDirty: true });
                }
              }}
              options={[
                { value: NO_WORKFLOW, label: copy.noWorkflow },
                // Grouped by surface, which names each: one job is a
                // workflow per surface (decided 2026-11-21).
                ...groupBySurface(
                  options.workflows.filter((w) => w.productKey === product),
                ).flatMap(({ items }) =>
                  items.map((w) => ({
                    value: w.id,
                    label:
                      w.surface === null
                        ? w.title
                        : `${w.title} · ${surfaceName(w.surface)}`,
                  })),
                ),
              ]}
            />
          )}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="scenario-tags">{copy.tags}</FieldLabel>
        <Controller
          control={control}
          name="tagIds"
          render={({ field }) => (
            <TagSelect
              id="scenario-tags"
              tags={tags}
              value={field.value}
              disabled={fieldsDisabled}
              onChange={field.onChange}
            />
          )}
        />
      </Field>
      <Controller
        control={control}
        name="agentModelIds"
        render={({ field }) => (
          <ScenarioModelPicker
            options={options.agentModels}
            value={field.value}
            onChange={field.onChange}
            disabled={fieldsDisabled}
          />
        )}
      />
      <Controller
        control={control}
        name="heldOut"
        render={({ field }) => (
          <label className="flex items-center gap-2 text-sm">
            <Switch
              disabled={fieldsDisabled}
              checked={field.value}
              onCheckedChange={field.onChange}
            />
            {copy.heldOutLabel}
          </label>
        )}
      />
      <Field data-invalid={Boolean(personaError)}>
        <FieldLabel htmlFor="scenario-persona">{copy.persona}</FieldLabel>
        <Controller
          control={control}
          name="persona"
          render={({ field }) => (
            <Input
              id="scenario-persona"
              placeholder={copy.personaPlaceholder}
              disabled={fieldsDisabled}
              aria-invalid={Boolean(personaError)}
              aria-describedby={
                personaError ? 'scenario-persona-error' : undefined
              }
              value={field.value ?? ''}
              onChange={(event) => field.onChange(event.target.value || null)}
            />
          )}
        />
        {personaError ? (
          <FieldError id="scenario-persona-error">{personaError}</FieldError>
        ) : null}
      </Field>
      {workflowId === null ? (
        <div className="grid grid-cols-2 gap-4">
          <Field>
            <FieldLabel htmlFor="scenario-surface">{copy.surface}</FieldLabel>
            <Controller
              control={control}
              name="surface"
              render={({ field }) => (
                <ScenarioChoice
                  id="scenario-surface"
                  value={field.value ?? ANY_SURFACE}
                  disabled={fieldsDisabled}
                  onChange={(v) => field.onChange(v === ANY_SURFACE ? null : v)}
                  options={[
                    { value: ANY_SURFACE, label: copy.anySurface },
                    ...SIMULATION_SURFACES.map((s) => ({
                      value: s,
                      label: surfaceName(s),
                    })),
                  ]}
                />
              )}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="scenario-starter">
              {copy.starterRepository}
            </FieldLabel>
            <ScenarioChoice
              id="scenario-starter"
              value={starterValue}
              disabled={fieldsDisabled}
              onChange={(v) => {
                if (v === STARTER_AUTO) {
                  form.setValue('starterMode', 'auto', { shouldDirty: true });
                  form.setValue('starterRepositoryId', null, {
                    shouldDirty: true,
                  });
                } else if (v === STARTER_EMPTY) {
                  form.setValue('starterMode', 'empty', { shouldDirty: true });
                  form.setValue('starterRepositoryId', null, {
                    shouldDirty: true,
                  });
                } else {
                  form.setValue('starterMode', 'selected', {
                    shouldDirty: true,
                  });
                  form.setValue('starterRepositoryId', v, {
                    shouldDirty: true,
                  });
                }
              }}
              options={[
                { value: STARTER_AUTO, label: copy.starterAuto },
                { value: STARTER_EMPTY, label: copy.starterEmpty },
                ...(options.starterRepositories ?? []).map((repo) => ({
                  value: repo.id,
                  label: repo.displayName,
                })),
              ]}
            />
          </Field>
        </div>
      ) : null}
      <Field data-invalid={Boolean(judgeError)}>
        <FieldLabel htmlFor="scenario-judge-instructions">
          {copy.judgeInstructions}
        </FieldLabel>
        <Controller
          control={control}
          name="judgeInstructions"
          render={({ field }) => (
            <Textarea
              id="scenario-judge-instructions"
              rows={3}
              placeholder={copy.judgeInstructionsPlaceholder}
              disabled={fieldsDisabled}
              aria-invalid={Boolean(judgeError)}
              aria-describedby={
                judgeError ? 'scenario-judge-instructions-error' : undefined
              }
              value={field.value ?? ''}
              onChange={(event) => field.onChange(event.target.value || null)}
            />
          )}
        />
        {judgeError ? (
          <FieldError id="scenario-judge-instructions-error">
            {judgeError}
          </FieldError>
        ) : null}
      </Field>
      <Controller
        control={control}
        name="browser"
        render={({ field }) => (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              disabled={fieldsDisabled}
              checked={field.value !== false}
              onCheckedChange={(v) => field.onChange(v === true)}
            />
            {copy.browser}
          </label>
        )}
      />
    </FieldGroup>
  );
}
