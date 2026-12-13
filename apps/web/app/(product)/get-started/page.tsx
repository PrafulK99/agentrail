import { redirect } from 'next/navigation';
import { routes } from '../../../lib/routes';

export default async function GetStartedRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams)) {
    if (Array.isArray(value)) for (const item of value) query.append(key, item);
    else if (value !== undefined) query.set(key, value);
  }
  redirect(
    query.size === 0
      ? routes.getStarted
      : `${routes.getStarted}?${query.toString()}`,
  );
}
