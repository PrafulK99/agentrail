import { SdkSetupScreen } from '../../../../features/sdk-setup/screen';

// SDK setup across repositories. Where setup is not available to the
// organization, the screen goes on to Settings · Journeys, as this URL did.
export default function JourneysSetupPage() {
  return <SdkSetupScreen />;
}
