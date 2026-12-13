import { siteHost } from '@agentrail/contracts/site';
import { find } from 'linkifyjs';

/**
 * The sites a piece of prose names, each once, as `siteHost` gives them:
 * `checker.example.org` for "AgentCheck (https://www.checker.example.org/docs)" and
 * for a bare "checker.example.org". `linkifyjs` finds the links, with or without
 * a scheme, against the full IANA list of top-level domains; an email
 * address is not a link. A file name on a country's domain reads as one
 * (`README.md`): the reader decides what a host it does not know means.
 * Here, not in `@agentrail/contracts/site`: that module is browser-safe and
 * carries no link finder. Pure.
 */
export function hostsNamedIn(text: string): string[] {
  return [
    ...new Set(
      find(text, 'url').flatMap(({ href }) => {
        const host = siteHost(href);
        return host === null ? [] : [host];
      }),
    ),
  ];
}
