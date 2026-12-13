import type { SdkSetupAttemptFailure } from '@agentrail/contracts';

/**
 * The customer's sentence for each way a Cloud attempt ends that the
 * attempt lifecycle writes: what
 * happened, from the customer's side, and what they can do. The technical
 * text (GitHub's words, the runner's) is logged with the attempt's ids, never
 * stored here. The endings the publish step writes are its own. Pure.
 */
export const ATTEMPT_SENTENCES = {
  could_not_start:
    'Agentrail could not start the run for this repository. Run it again.',
  clone_failed:
    "Agentrail could not copy this repository from GitHub. Run it again; if it fails again, check that Agentrail's GitHub app can still read it.",
  github_refused:
    "GitHub refused to let Agentrail read this repository. Check the GitHub organization's access policies, then run it again.",
  connection_ended:
    'The GitHub connection was removed, so this run stopped. Connect GitHub again in Integrations, then run the repository again.',
  agent_ended:
    'The setup agent stopped before it finished, so nothing was published. Run the repository again.',
  // The machine was stopped, or the runner could not collect or upload what
  // the agent left: either way the run stopped before its result was saved.
  interrupted:
    'The run stopped before its result was saved, so nothing was published. Run the repository again.',
  lease_expired:
    'The machine running this repository stopped answering. Run the repository again.',
  provider_refused:
    "The AI model provider refused Agentrail's requests, so this run stopped. The problem is on Agentrail's side; run the repository again later.",
  no_result:
    'The setup agent finished without a report Agentrail could read, so nothing was published. Run the repository again.',
  secret_found:
    "The setup agent's report, report.json, held something shaped like a secret, so nothing was published. Run the repository again.",
  publish_gave_up:
    'Agentrail could not finish opening the pull request, so nothing was published. Run the repository again.',
} as const satisfies Partial<Record<SdkSetupAttemptFailure, string>>;
