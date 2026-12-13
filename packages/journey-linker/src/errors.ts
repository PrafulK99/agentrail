/** An event names another tenant than the one being linked. */
export class MixedTenantError extends Error {
  override readonly name = 'MixedTenantError';
}

/** Two events share an id but not their content: one of them is not that event. */
export class DuplicateEventError extends Error {
  override readonly name = 'DuplicateEventError';
}

/** Two different events claim one span: a trace that cannot be read honestly. */
export class DuplicateSpanError extends Error {
  override readonly name = 'DuplicateSpanError';
}

/** The linker broke one of its own invariants: a bug here, never bad input. */
export class LinkageInvariantError extends Error {
  override readonly name = 'LinkageInvariantError';
}
