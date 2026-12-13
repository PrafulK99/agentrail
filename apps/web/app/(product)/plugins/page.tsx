import { redirectMoved, type PageSearchParams } from '../../../lib/moved-route';
import { routes } from '../../../lib/routes';

// Plugins moved into Settings; one plugin's page stays at /plugins/:id.
export default async function PluginsRedirect({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  return redirectMoved(routes.plugins, searchParams);
}
