import { redirect } from 'next/navigation';
import { routes } from '../../../lib/routes';

// Asks live inside their workflow now; old links land on Workflows.
export default function ScenariosPage() {
  redirect(routes.workflows);
}
