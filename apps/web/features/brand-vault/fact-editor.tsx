'use client';
import {
  brandFactCreateAttributeSchema,
  type BrandVaultFact,
  type BrandVaultFactCreateRequest,
  type BrandVaultFactEditRequest,
} from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { Textarea } from '@agentrail/ui/components/textarea';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  Controller,
  useForm,
  useWatch,
  type UseFormReturn,
} from 'react-hook-form';
import { z } from 'zod';
import { RequestError } from '../../components/feedback/request-error';
import { writeErrorMessage } from '../../lib/api-error-message';
import { vaultCopy as copy } from './copy';
import { entityName, type VaultEntity } from './model';

import {
  factFormSchema,
  initialFields,
  initialMode,
  valueFields,
  type ValueField,
} from './fact-fields';
export function FactEditor({
  open = true,
  entities,
  fact,
  selectedEntityId,
  pending,
  locked,
  error,
  onClose,
  restoreFocus,
  onAdd,
  onEdit,
}: {
  open?: boolean;
  entities: readonly VaultEntity[];
  fact?: BrandVaultFact | undefined;
  selectedEntityId: string;
  pending: boolean;
  locked: boolean;
  error: unknown;
  onClose: () => void;
  restoreFocus: () => void;
  onAdd: (input: BrandVaultFactCreateRequest) => void;
  onEdit: (fact: BrandVaultFact, input: BrandVaultFactEditRequest) => void;
}) {
  const form = useForm<
    z.input<typeof factFormSchema>,
    unknown,
    z.output<typeof factFormSchema>
  >({
    resolver: zodResolver(factFormSchema),
    defaultValues: {
      entityId: fact ? fact.entityId : selectedEntityId,
      attribute: fact ? fact.attribute : 'name',
      fields: initialFields(fact),
      mode: initialMode(fact),
      linkedEntityId: fact?.linkedEntityId ?? '',
    },
  });
  const attribute = useWatch({ control: form.control, name: 'attribute' });
  const mode = useWatch({ control: form.control, name: 'mode' });
  function submit(input: z.output<typeof factFormSchema>) {
    const link = input.linkedEntityId
      ? { linkedEntityId: input.linkedEntityId }
      : {};
    if (fact) {
      onEdit(fact, { value: input.value, ...link });
      return;
    }
    onAdd({
      entityId: input.entityId,
      // The pickers offer only what a person may add.
      attribute: brandFactCreateAttributeSchema.parse(input.attribute),
      value: input.value,
      ...link,
    });
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus();
        }}
        showCloseButton={!pending}
        className="max-h-[85vh] overflow-y-auto sm:max-w-xl"
      >
        <DialogHeader>
          <DialogTitle>{fact ? copy.edit : copy.add}</DialogTitle>
          <DialogDescription>{copy.editorDescription}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          onSubmit={(event) => void form.handleSubmit(submit)(event)}
          className="flex flex-col gap-4"
        >
          <FieldGroup>
            <Field data-invalid={Boolean(form.formState.errors.entityId)}>
              <FieldLabel htmlFor="vault-entity">{copy.entity}</FieldLabel>
              <Controller
                control={form.control}
                name="entityId"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={field.onChange}
                    disabled={pending || Boolean(fact)}
                  >
                    <SelectTrigger
                      id="vault-entity"
                      aria-invalid={Boolean(form.formState.errors.entityId)}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {entities.map((entity) => (
                          <SelectItem key={entity.id} value={entity.id}>
                            {entityName(entity)}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError>{form.formState.errors.entityId?.message}</FieldError>
            </Field>
            <Field>
              <FieldLabel htmlFor="vault-attribute">
                {copy.attribute}
              </FieldLabel>
              <Controller
                control={form.control}
                name="attribute"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={(value) => {
                      field.onChange(value);
                      form.setValue('fields', {});
                      form.setValue(
                        'mode',
                        value === 'transport' ? 'remote' : 'operation',
                      );
                    }}
                    disabled={pending || Boolean(fact)}
                  >
                    <SelectTrigger id="vault-attribute">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {brandFactCreateAttributeSchema.options.map(
                          (attribute) => (
                            <SelectItem key={attribute} value={attribute}>
                              {copy.label(attribute)}
                            </SelectItem>
                          ),
                        )}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
            {attribute === 'operation' || attribute === 'transport' ? (
              <Field>
                <FieldLabel htmlFor="vault-mode">
                  {copy.operationType}
                </FieldLabel>
                <Controller
                  control={form.control}
                  name="mode"
                  render={({ field }) => (
                    <Select
                      value={field.value}
                      onValueChange={field.onChange}
                      disabled={pending}
                    >
                      <SelectTrigger id="vault-mode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          {(attribute === 'transport'
                            ? (['remote', 'local'] as const)
                            : (['operation', 'web'] as const)
                          ).map((item) => (
                            <SelectItem key={item} value={item}>
                              {copy.modes[item]}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  )}
                />
              </Field>
            ) : null}
            {valueFields(attribute, mode).map((field) => (
              <AttributeField
                key={`${attribute}:${mode}:${field.key}`}
                field={field}
                form={form}
                pending={pending}
              />
            ))}
            <Field>
              <FieldLabel htmlFor="vault-link">{copy.linkedEntity}</FieldLabel>
              <Controller
                control={form.control}
                name="linkedEntityId"
                render={({ field }) => (
                  <Select
                    value={field.value || 'none'}
                    onValueChange={(value) =>
                      field.onChange(value === 'none' ? '' : value)
                    }
                    disabled={pending}
                  >
                    <SelectTrigger id="vault-link">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {attribute !== 'belongs_to' &&
                        attribute !== 'competes_with' ? (
                          <SelectItem value="none">{copy.noLink}</SelectItem>
                        ) : null}
                        {entities
                          .filter(
                            (entity) =>
                              entity.id !==
                              (fact?.entityId ?? form.getValues('entityId')),
                          )
                          .map((entity) => (
                            <SelectItem key={entity.id} value={entity.id}>
                              {entityName(entity)}
                            </SelectItem>
                          ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
          </FieldGroup>
          {error ? (
            <RequestError
              error={error}
              message={writeErrorMessage(error, !fact)}
            />
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={onClose}
            >
              {copy.cancel}
            </Button>
            <Button disabled={pending || locked}>
              {pending ? copy.saving : copy.save}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type FactForm = UseFormReturn<
  z.input<typeof factFormSchema>,
  unknown,
  z.output<typeof factFormSchema>
>;
function AttributeField({
  field,
  form,
  pending,
}: {
  field: ValueField;
  form: FactForm;
  pending: boolean;
}) {
  const id = `vault-value-${field.key}`;
  const error = form.formState.errors.fields?.[field.key];
  const options = field.kind === 'boolean' ? ['true', 'false'] : field.options;
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel htmlFor={id}>
        {copy.label(field.key)}
        {field.optional ? ` ${copy.optional}` : ''}
      </FieldLabel>
      {field.kind === 'enum' || field.kind === 'boolean' ? (
        <Controller
          control={form.control}
          name={`fields.${field.key}`}
          render={({ field: control }) => (
            <Select
              value={control.value || 'unset'}
              onValueChange={(value) =>
                control.onChange(value === 'unset' ? '' : value)
              }
              disabled={pending}
            >
              <SelectTrigger
                id={id}
                aria-invalid={Boolean(error)}
                aria-describedby={`${id}-error`}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="unset">{copy.notStated}</SelectItem>
                  {options.map((item) => (
                    <SelectItem key={item} value={item}>
                      {item === 'true'
                        ? copy.yes
                        : item === 'false'
                          ? copy.no
                          : copy.label(item)}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          )}
        />
      ) : field.kind === 'json' || field.kind === 'lines' ? (
        <Textarea
          id={id}
          rows={5}
          {...form.register(`fields.${field.key}`)}
          disabled={pending}
          aria-invalid={Boolean(error)}
          aria-describedby={`${id}-help ${id}-error`}
        />
      ) : (
        <Input
          id={id}
          type={field.kind === 'number' ? 'number' : 'text'}
          {...form.register(`fields.${field.key}`)}
          disabled={pending}
          aria-invalid={Boolean(error)}
          aria-describedby={`${id}-error`}
        />
      )}
      {field.kind === 'json' || field.kind === 'lines' ? (
        <FieldDescription id={`${id}-help`}>
          {field.kind === 'json' ? copy.schemaHelp : copy.linesHelp}
        </FieldDescription>
      ) : null}
      {error ? (
        <FieldError id={`${id}-error`}>{error.message}</FieldError>
      ) : null}
    </Field>
  );
}
