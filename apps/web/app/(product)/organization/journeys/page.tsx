import {
  redirectMoved,
  type PageSearchParams,
} from '../../../../lib/moved-route';
import { routes } from '../../../../lib/routes';

// Journeys settings merged into Settings › Sources.
export default async function JourneySettingsRedirect({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  return redirectMoved(routes.sources, searchParams);
}
