import { z } from 'zod';

import { canonicalUuidSchema } from './auth-tenancy/common.js';

export const bulkIdsSchema = z
  .array(canonicalUuidSchema)
  .min(1)
  .max(100)
  .overwrite((ids) => [...new Set(ids)]);

export const bulkSelectionFields = {
  workflowIds: bulkIdsSchema.optional(),
  scenarioIds: bulkIdsSchema.optional(),
};

export function hasOneBulkSelection(selection: BulkSelection): boolean {
  return (
    (selection.workflowIds === undefined) !==
    (selection.scenarioIds === undefined)
  );
}

export const bulkSelectionError = 'Provide either workflowIds or scenarioIds.';

export interface BulkSelection {
  readonly workflowIds?: readonly string[] | undefined;
  readonly scenarioIds?: readonly string[] | undefined;
}
