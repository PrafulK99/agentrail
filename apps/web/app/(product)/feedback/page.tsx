import { redirectMoved, type PageSearchParams } from '../../../lib/moved-route';
import { routes } from '../../../lib/routes';

// Feedback moved into Settings; one project's page stays at /feedback/:id.
export default async function FeedbackRedirect({
  searchParams,
}: {
  searchParams: PageSearchParams;
}) {
  return redirectMoved(routes.feedback, searchParams);
}
