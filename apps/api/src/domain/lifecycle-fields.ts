export function buildStatusChange<Status extends string>(input: {
  status: Status;
  changedBy: string | null;
  now: Date;
}) {
  return {
    status: input.status,
    status_changed_at: input.now,
    status_changed_by: input.changedBy,
    updated_at: input.now,
  } as const;
}

/** `deletedBy` is null when the system deletes, as a status change allows. */
export function buildSoftDelete<DeletedBy extends string | null>(input: {
  deletedBy: DeletedBy;
  now: Date;
}) {
  return {
    deleted_at: input.now,
    deleted_by: input.deletedBy,
    updated_at: input.now,
  } as const;
}
