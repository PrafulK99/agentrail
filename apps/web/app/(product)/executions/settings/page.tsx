import { redirect } from 'next/navigation';
import { routes } from '../../../../lib/routes';

// The settings page became the Run settings dialog: this link opens the
// Executions list with the dialog open.
export default function RunSettingsPage() {
  redirect(routes.executionsWithSettings);
}
