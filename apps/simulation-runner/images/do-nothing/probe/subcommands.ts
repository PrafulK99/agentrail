/**
 * The subcommands a CLI's `--help` lists (runtime LLD 11, step 4): the first
 * word of each entry line in every section of the help except the ones whose
 * heading names usage, flags, options, examples, description, version,
 * learn more, help topics, plugins, arguments or environment.
 *
 * Measured on ten CLIs' real help (test/fixtures/cli-help/): commander,
 * cobra, clap-style, oclif and yargs each print a section of entries, but
 * the sections are not always called "commands" -- Vercel groups its
 * commands under "Deploy and Develop:" and the like, flyctl under "Deploying
 * apps & machines", Wrangler under "ACCOUNT" and "COMPUTE & AI" -- so a
 * section is kept unless its heading names something that is not a command.
 *
 * Plain functions over a string, importing nothing: argus-probe runs it under
 * the image's Node, and the runner's tests import it from here.
 */

/** Headings whose entries are not subcommands. */
const NOT_COMMANDS =
  /\b(usage|flags?|options?|examples?|description|version|learn more|help topics?|plugins?|arguments?|environment)\b/i;

const WORD = /^[a-z0-9][a-z0-9_:.-]*$/i;

// Colour codes, should a CLI print them with NO_COLOR set.
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

interface Line {
  readonly indent: number;
  readonly text: string;
}

function toLines(helpText: string): readonly Line[] {
  return helpText
    .replace(ANSI, '')
    .split(/\r?\n/)
    .map((raw) => {
      const text = raw.trimEnd();
      return {
        indent: text.length - text.trimStart().length,
        text: text.trim(),
      };
    });
}

/**
 * A heading: a line ending in a colon with no column gap in it, a line in
 * capitals, or a line whose next non-blank line is indented further and that
 * has no column gap (flyctl's "Deploying apps & machines").
 */
function isHeading(lines: readonly Line[], index: number): boolean {
  const line = lines[index];
  if (line === undefined || line.text === '' || /\s{2,}/.test(line.text)) {
    return false;
  }
  if (line.text.endsWith(':') || /^[A-Z][A-Z0-9 &/-]*$/.test(line.text)) {
    return true;
  }
  const next = lines
    .slice(index + 1)
    .find((candidate) => candidate.text !== '');
  return next !== undefined && next.indent > line.indent;
}

/** The entry's first word, past a `$` prompt and the CLI's own name. */
function entryWord(text: string, cli: string): string | undefined {
  const words = text.replace(/^\$\s+/, '').split(/\s+/);
  const first = words[0] === cli ? words[1] : words[0];
  const word = first?.replace(/[,:]$/, '');
  return word !== undefined && WORD.test(word) ? word : undefined;
}

export function readSubcommands(
  cli: string,
  helpText: string,
): readonly string[] {
  const lines = toLines(helpText);
  const found = new Set<string>();
  let keep = false;
  let entryIndent: number | undefined;
  lines.forEach((line, index) => {
    if (line.text === '') {
      return;
    }
    if (isHeading(lines, index)) {
      keep = !NOT_COMMANDS.test(line.text) || /commands/i.test(line.text);
      entryIndent = undefined;
      return;
    }
    if (!keep) {
      return;
    }
    entryIndent ??= line.indent;
    if (line.indent < entryIndent) {
      // Back out past the entries: prose after the section, not in it.
      keep = false;
      return;
    }
    if (line.indent > entryIndent) {
      // A description wrapped onto its own line.
      return;
    }
    const word = entryWord(line.text, cli);
    if (word !== undefined) {
      found.add(word);
    }
  });
  return [...found];
}
