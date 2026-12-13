import { redirectMoved, type PageSearchParams } from '../../../lib/moved-route';
import { routes } from '../../../lib/routes';

// Sources moved into Settings.
export default async function SourcesRedirect({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  return redirectMoved(routes.sources, searchParams);
}
