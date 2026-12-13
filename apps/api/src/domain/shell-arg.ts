/**
 * Helpers for inspecting shell command arguments (variable expansion and
 * `--flag=value` syntax) without ad-hoc regexes in callers. Pure.
 */

const SHELL_VARIABLE = /\$(?:[a-z_]\w*|\{[^}]+\})/iu;

/** Whether a shell token or snippet references a `$VAR` or `${VAR}` expansion. */
export function hasShellVariable(text: string): boolean {
  return SHELL_VARIABLE.test(text);
}

/** Strip a leading `--flag=` prefix from a CLI argument, returning the value or the original argument. */
export function cliFlagValue(arg: string): string {
  if (!arg.startsWith('--')) return arg;
  const eq = arg.indexOf('=');
  return eq > 2 ? arg.slice(eq + 1) : arg;
}
