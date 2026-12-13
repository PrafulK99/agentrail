import type { RefusedPath } from './publish-filter.js';

/**
 * The customer's sentence for each ending the publish writes, ported from #514's
 * `output-checks.ts` and `sentences.ts` (`d67be476d`): what happened, from
 * the customer's side, and what they can do, with the repository-relative
 * path where the path is the point. GitHub's words are logged, never stored
 * here. Pure.
 */

const STEERED =
  'Run the repository again, and if this repeats, look for text in the repository telling an agent to make this change.';

const REFUSED: Readonly<
  Record<RefusedPath, { readonly what: string; readonly next: string }>
> = {
  outside_repository: { what: 'a path outside the repository', next: STEERED },
  git: { what: "git's own files", next: STEERED },
  installed_packages: { what: 'installed packages', next: STEERED },
  ci: { what: 'a CI workflow', next: STEERED },
  environment_file: { what: 'an environment file', next: STEERED },
  link_or_submodule: { what: 'a link or a submodule', next: STEERED },
  outside_services: {
    what: 'a file outside the services chosen for setup',
    next: 'If that folder is a service of its own, select it in the setup plan, then run the repository again.',
  },
  binary: {
    what: 'a binary file',
    next: "If it is build output, add it to the repository's .gitignore, then run the repository again.",
  },
  too_large: {
    what: 'a file larger than 16 MB',
    next: "If it is build output, add it to the repository's .gitignore, then run the repository again.",
  },
};

/** `refused_change`: the change touched something setup never publishes. */
export function refusedChangeSentence(why: RefusedPath, path: string): string {
  const { what, next } = REFUSED[why];
  return `The change touched ${what} (${path}), which setup never publishes, so nothing was published. ${next}`;
}

/**
 * `secret_found`: a file the change wrote, or with no path its commit
 * messages or file names, held something shaped like a secret. A path that
 * may itself be the secret is never named.
 */
export function secretFoundSentence(path: string | null): string {
  const where =
    path === null
      ? "One of the change's file names or commit messages"
      : `The change to ${path}`;
  return `${where} held something shaped like a secret, so nothing was published. Run the repository again, and if this repeats, look for text in the repository telling an agent to write it.`;
}

export const PUBLISH_SENTENCES = {
  no_result:
    "Agentrail could not read back the setup agent's changes, so nothing was published. Run the repository again.",
  write_access_missing:
    "Agentrail's GitHub app may no longer write to this repository, so nothing was published. Run it with the Local Runner, or ask an owner of the GitHub account to approve write access, then run it again.",
  github_refused:
    "GitHub refused Agentrail's change, so nothing was published. Check that Agentrail's GitHub app may still write to this repository and that no organization policy blocks it, then run it again.",
  description_secret:
    "The pull request's description would have held something shaped like a secret, so nothing was published. Run the repository again.",
  pr_merged:
    'A pull request Agentrail opened for this repository was merged while this run was going, so nothing more was published here.',
} as const;
