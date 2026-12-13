import { redirect } from 'next/navigation';

export type PageSearchParams = Promise<
  Record<string, string | string[] | undefined>
>;

/**
 * Sends an old address to the page that replaced it, keeping its query, so a
 * saved link to a filtered view still opens that view. `extra` fills a query
 * value only when the old link did not carry one.
 */
export async function redirectMoved(
  to: string,
  searchParams: PageSearchParams,
  extra: Record<string, string> = {},
): Promise<never> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (Array.isArray(value)) for (const item of value) query.append(key, item);
    else if (value !== undefined) query.set(key, value);
  }
  for (const [key, value] of Object.entries(extra))
    if (!query.has(key)) query.set(key, value);
  redirect(query.size === 0 ? to : `${to}?${query.toString()}`);
}
