'use client';
import { useState } from 'react';
import type { SimulationSurface, WorkflowJobAdded } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import { CheckboxOption } from '@agentrail/ui/components/checkbox-option';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
} from '@agentrail/ui/components/dialog';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from '@agentrail/ui/components/field';
import { Input } from '@agentrail/ui/components/input';
import { Skeleton } from '@agentrail/ui/components/skeleton';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@agentrail/ui/components/select';
import { useAddWorkflowJob } from '../../api/workflows/mutations';
import { useWorkflowOptions } from '../../api/workflows/queries';
import { RequestError } from '../../components/feedback/request-error';
import { readFailure, writeErrorMessage } from '../../lib/api-error-message';
import { InfoTip } from '@agentrail/ui/components/info-tip';
import { tooltips } from '../../copy/tooltips';
import { workflowCopy as copy } from './copy';

/**
 * Adding a workflow in one sentence (decided 2026-11-21): the job
 * in the person's own words, then the surfaces this product has, all ticked;
 * each ticked surface becomes its own workflow with its own attempt.
 * Agentrail writes its goal, tries the job, and writes the steps from what
 * it recorded. The full definition stays one link away.
 */
export function AddWorkflowDialog({
  open,
  onClose,
  onAdded,
  onFullDefinition,
}: {
  open: boolean;
  onClose: () => void;
  onAdded: (added: WorkflowJobAdded) => void;
  onFullDefinition: () => void;
}) {
  const create = useAddWorkflowJob();
  // The products and their surfaces; a surface is "none" only once this read
  // has answered, never while it loads or after it failed.
  const options = useWorkflowOptions(undefined);
  const products = options.data?.products;
  const [job, setJob] = useState('');
  const [productKey, setProductKey] = useState<string>();
  const [unticked, setUnticked] = useState<ReadonlySet<SimulationSurface>>(
    new Set(),
  );
  const product =
    products?.find(({ key }) => key === productKey) ?? products?.[0];
  const surfaces = (product?.surfaces ?? []).filter(
    (surface) => !unticked.has(surface),
  );
  const ready = job.trim() !== '' && surfaces.length > 0 && !create.isPending;
  function submit() {
    if (!ready || product === undefined) return;
    create.mutate(
      { job: job.trim(), productKey: product.key, surfaces },
      { onSuccess: onAdded },
    );
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !create.isPending) onClose();
      }}
    >
      <DialogContent aria-describedby={undefined} className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{copy.addTitle}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="add-workflow-job">
                {copy.jobLabel}
              </FieldLabel>
              <Input
                id="add-workflow-job"
                value={job}
                autoFocus
                placeholder={copy.jobPlaceholder}
                onChange={(event) => setJob(event.target.value)}
              />
            </Field>
            {options.isError ? (
              <RequestError
                error={options.error}
                message={readFailure(options.error, copy.optionsFailed)}
                retry={() => void options.refetch()}
              />
            ) : null}
            {products === undefined ? (
              options.isError ? null : (
                <div role="status">
                  <span className="sr-only">{copy.loadingSurfaces}</span>
                  <Skeleton aria-hidden="true" className="h-9 w-full" />
                </div>
              )
            ) : (
              <ProductSurfaces
                products={products}
                product={product}
                unticked={unticked}
                ticked={surfaces.length}
                onProduct={(value) => {
                  setProductKey(value);
                  setUnticked(new Set());
                }}
                onUnticked={setUnticked}
              />
            )}
          </FieldGroup>
          {create.error ? (
            <RequestError
              error={create.error}
              message={writeErrorMessage(create.error)}
            />
          ) : null}
          <DialogFooter className="items-center sm:justify-between">
            <Button
              type="button"
              variant="link"
              size="sm"
              disabled={create.isPending}
              onClick={onFullDefinition}
            >
              {copy.writeDefinition}
            </Button>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="secondary"
                disabled={create.isPending}
                onClick={onClose}
              >
                {copy.cancel}
                <DialogKeyHint action="close" />
              </Button>
              <Button type="submit" disabled={!ready}>
                {create.isPending ? copy.creating : copy.addWorkflow}
                <DialogKeyHint action="submit" />
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type Product = NonNullable<
  ReturnType<typeof useWorkflowOptions>['data']
>['products'][number];

/**
 * The product, always shown, and its surfaces as checkbox cards, each ticked
 * one a workflow of its own; the line under them counts those workflows.
 */
function ProductSurfaces({
  products,
  product,
  unticked,
  ticked,
  onProduct,
  onUnticked,
}: {
  products: readonly Product[];
  product: Product | undefined;
  unticked: ReadonlySet<SimulationSurface>;
  ticked: number;
  onProduct: (key: string) => void;
  onUnticked: (
    update: (before: ReadonlySet<SimulationSurface>) => Set<SimulationSurface>,
  ) => void;
}) {
  return (
    <>
      {product !== undefined ? (
        <Field>
          <FieldLabel>{copy.filterProduct}</FieldLabel>
          <Select value={product.key} onValueChange={onProduct}>
            <SelectTrigger aria-label={copy.filterProduct}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {products.map((each) => (
                <SelectItem key={each.key} value={each.key}>
                  {each.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      ) : null}
      <Field>
        <FieldLabel
          id="add-workflow-surfaces"
          className="flex items-center gap-1"
        >
          {copy.surfacesLabel}
          <InfoTip label={copy.aboutSurfaces}>
            <span className="flex flex-col gap-1">
              <span>{tooltips.glossary.surface}</span>
              <span>{copy.surfacesHint}</span>
            </span>
          </InfoTip>
        </FieldLabel>
        {product === undefined || product.surfaces.length === 0 ? (
          <FieldDescription>{copy.noSurfaces}</FieldDescription>
        ) : (
          <>
            <div
              role="group"
              aria-labelledby="add-workflow-surfaces"
              className="grid gap-2 sm:grid-cols-2"
            >
              {product.surfaces.map((surface) => (
                <CheckboxOption
                  key={surface}
                  checked={!unticked.has(surface)}
                  onCheckedChange={(checked) =>
                    onUnticked((before) => {
                      const next = new Set(before);
                      if (checked === true) next.delete(surface);
                      else next.add(surface);
                      return next;
                    })
                  }
                >
                  {copy.surfaces[surface]}
                </CheckboxOption>
              ))}
            </div>
            <FieldDescription>{copy.addsWorkflows(ticked)}</FieldDescription>
          </>
        )}
      </Field>
    </>
  );
}
