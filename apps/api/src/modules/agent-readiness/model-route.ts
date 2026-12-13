/**
 * A model question's writer as the model router gave it for the question's
 * route: the writer, or the setting its provider needs that is not set. A
 * question with no writer is not asked, naming that setting; it never goes
 * to another provider instead.
 */
export type Routed<W> = W | { readonly notSet: string };

/** A route's model, `provider:model`, as its provider names it. */
export function modelOf(route: string): string {
  return route.slice(route.indexOf(':') + 1);
}
