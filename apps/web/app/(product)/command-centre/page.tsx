import { redirect } from 'next/navigation';
import { routes } from '../../../lib/routes';

// Command centre is gone; old links land on Home.
export default function CommandCentrePage() {
  redirect(routes.productHome);
}
