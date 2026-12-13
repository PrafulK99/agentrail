import { redirect } from 'next/navigation';
import { routes } from '../../lib/routes';

// The tools step lives on /onboarding. This address remains so an old link
// still opens it.
export default function SetupPage() {
  redirect(routes.onboarding);
}
