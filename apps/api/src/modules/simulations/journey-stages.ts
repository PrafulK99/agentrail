import {
  SIMULATION_JOURNEY_CHECKS,
  SIMULATION_PROJECT_FOLDER,
  SIMULATION_WEB_TOOLS,
  type SimulationJourneyAction,
  type SimulationJourneyCheck,
  type SimulationJourneyStage,
} from '@agentrail/contracts';

import { BROWSER_SERVER, mcpCallOf } from './mcp-calls.js';
import type { RenderedRow, RowContent } from './session-rendering.js';

/**
 * A run's steps, what each did, and the stage each belongs to,
 * decided by fixed rules over the
 * rendered rows and never by a model. Pure: the rows in, the stages out.
 *
 * A step's action is read from its whole call, in one order: install, check,
 * edit, web or package docs, reading the project, anything else. A shell
 * command often chains several (`npm install mailer && grep … node_modules`),
 * and the first rule that matches anywhere in it wins. Judging's step list
 * reads a command by the same install and shell-splitting rules, so the
 * journey and the judged facts read a command the same way. The same reading names
 * what the step was about -- the packages, the file, the check -- for the
 * plain words a reader sees.
 */

type Call = Extract<RowContent, { type: 'call' }>;
type Output = Extract<RowContent, { type: 'output' }>;

// How a shell command is read: shared with judging's step list.

export const SHELL_TOOLS = new Set(['bash', 'shell']);

function isEdit(call: Call): boolean {
  return /write|edit|patch/i.test(call.tool);
}

/**
 * Split on `&&`, `||`, `;`, newlines and pipes outside quotes. `andOnly`:
 * every split was `&&`, so a chain that succeeded ran every command and
 * each succeeded.
 */
export function segmentsOf(command: string): {
  segments: string[];
  piped: boolean;
  andOnly: boolean;
} {
  const segments: string[] = [];
  let current = '';
  let quote: string | undefined;
  let piped = false;
  let andOnly = true;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] ?? '';
    if (quote !== undefined) {
      current += character;
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      current += character;
      continue;
    }
    const two = command.slice(index, index + 2);
    if (two === '&&' || two === '||') {
      if (two === '||') andOnly = false;
      segments.push(current);
      current = '';
      index += 1;
      continue;
    }
    if (character === ';' || character === '\n' || character === '|') {
      if (character === '|') piped = true;
      andOnly = false;
      segments.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  segments.push(current);
  return {
    segments: segments.map((one) => one.trim()).filter((one) => one !== ''),
    piped,
    andOnly,
  };
}

/**
 * One command's words as the shell reads them, without running anything:
 * `mailer emails send --subject "Order paid"` → `mailer`, `emails`, `send`,
 * `--subject`, `Order paid`. Single quotes keep every character; double
 * quotes and a bare backslash keep the next one.
 *
 * Hand-written because no maintained package reads POSIX words this way
 * (measured 2026-11-09 against this function, on its test rows and on
 * random commands):
 * - `shell-quote` cuts `a#b` at the `#` (a comment starts only at a word's
 *   start), and splits `src/app/(dashboard)/page.tsx` and `2>/dev/null`
 *   into operators;
 * - `shlex` keeps the backslash before `$` and a backtick inside double
 *   quotes (`"Costs \$5"` reads `Costs \$5`), and throws on a command cut
 *   short (an open quote, a trailing backslash);
 * - `shellwords` reads backslashes inside single quotes (`'a\b'` reads `ab`)
 *   and unescapes only the first escaped quote in a double-quoted word.
 */
export function shellWords(command: string): string[] {
  const words: string[] = [];
  let current = '';
  let started = false;
  let quote: string | undefined;
  for (let index = 0; index < command.length; index += 1) {
    const character = command[index] ?? '';
    if (quote === "'") {
      if (character === "'") quote = undefined;
      else current += character;
      continue;
    }
    if (character === '\\' && index + 1 < command.length) {
      const next = command[index + 1] ?? '';
      // Inside double quotes a backslash escapes only these.
      if (quote === undefined || '\\"$`'.includes(next)) {
        current += next;
        started = true;
        index += 1;
        continue;
      }
    }
    if (quote === '"') {
      if (character === '"') quote = undefined;
      else current += character;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      started = true;
      continue;
    }
    if (/\s/.test(character)) {
      if (started) words.push(current);
      current = '';
      started = false;
      continue;
    }
    current += character;
    started = true;
  }
  if (started) words.push(current);
  return words;
}

export const INSTALLERS: readonly RegExp[] = [
  /^(?:\S*\/)?(?:npm|pnpm|yarn|bun)\s+(?:i|install|add)\s+(.*)$/,
  /^(?:\S*\/)?(?:pip3?|python3?\s+-m\s+pip)\s+install\s+(.*)$/,
  /^(?:\S*\/)?uv\s+(?:add|pip\s+install)\s+(.*)$/,
  /^(?:\S*\/)?poetry\s+add\s+(.*)$/,
  /^(?:gem\s+install|bundle\s+add)\s+(.*)$/,
  /^go\s+get\s+(.*)$/,
  /^cargo\s+add\s+(.*)$/,
];

export function packagesIn(args: string): string[] {
  return args
    .split(/\s+/)
    .filter((arg) => arg !== '' && !arg.startsWith('-') && !/^\d?>/.test(arg))
    .map((arg) => arg.replace(/^['"]|['"]$/g, ''))
    .map((arg) =>
      arg.startsWith('@')
        ? `@${arg.slice(1).split('@')[0] ?? ''}`
        : (arg.split('@')[0] ?? arg),
    )
    .map((arg) => arg.split(/==|>=|<=|~=|\[/)[0] ?? arg)
    .filter((arg) => /^[@\w][\w@./-]*$/.test(arg))
    .map((arg) => arg.toLowerCase());
}

const CHECKS: readonly RegExp[] = [
  /^(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?(?:test|build|lint|typecheck|check)\b/,
  /^(?:npx\s+)?(?:tsc|vitest|jest|next\s+build|eslint)\b/,
  /(?:^|\/)(?:python3?|\.venv\/bin\/python)\s+(?:-m\s+pytest|manage\.py\s+(?:test|check))/,
  /^(?:\S*\/)?pytest\b/,
  /^(?:bundle\s+exec\s+)?(?:rspec|rails\s+test|rubocop)\b/,
  /^go\s+(?:test|build|vet)\b/,
  /^cargo\s+(?:test|build|check|clippy)\b/,
];

/** What a step received back, and the row it arrived in. */
export interface StepOutput {
  readonly seq: number;
  /** When its row was written. */
  readonly at: string;
  readonly text: string;
  readonly failed: boolean;
}

export interface JourneyStep {
  /** The row of the call, or of the message. */
  readonly seq: number;
  readonly at: string;
  readonly action: SimulationJourneyAction;
  /** For a `check` step, which check ran; null for one no rule names, and for every other action. */
  readonly check: SimulationJourneyCheck | null;
  /** What the step was about (`SimulationJourneyStep.subject`): from the call. */
  readonly subject: string | null;
  /**
   * The project files a `read_project` step opened
   * (`SimulationJourneyStep.files`); empty for every other action.
   */
  readonly files: readonly string[];
  /** The agent's own id for the call; undefined for a message. */
  readonly callId: string | undefined;
  /** Null for a message. */
  readonly tool: string | null;
  /** The call's input as the log shows it, or the message. */
  readonly input: string;
  /** Undefined when the record holds no answer to the call, and for a message. */
  readonly output: StepOutput | undefined;
  /**
   * For a browser call that moved the browser to no page (it read the page,
   * ran code on it, clicked without leaving it): the page the browser was
   * on, the last one reached before it. Undefined for every other step, and
   * for one made before the browser reached any page.
   */
  readonly onPage?: string;
}

/**
 * The rows that are a step: the agent's calls and its own words. Every kind
 * a call is filed under is here, or the journey and judging, which read
 * these steps, lose those calls.
 */
const STEP_KINDS: ReadonlySet<RenderedRow['kind']> = new Set([
  'msg',
  'tools',
  'web',
  'browser',
  'mcp',
  'cli',
]);

/**
 * Each call, with the output that answers it (by the agent's id, else in its
 * own row, as judging pairs them), and each message. The last message is the
 * agent's final answer.
 */
export function journeySteps(rows: readonly RenderedRow[]): JourneyStep[] {
  const answers = new Map<
    string,
    { seq: number; at: string; output: Output }
  >();
  for (const row of rows) {
    for (const content of row.content) {
      if (content.type === 'output' && content.callId !== undefined) {
        answers.set(content.callId, {
          seq: row.seq,
          at: row.at,
          output: content,
        });
      }
    }
  }
  const steps = rows.flatMap((row): JourneyStep[] => {
    if (!STEP_KINDS.has(row.kind)) return [];
    const calls = row.content.filter((one): one is Call => one.type === 'call');
    if (calls.length > 0) {
      return calls.map((call) => {
        const own = row.content.find(
          (one): one is Output => one.type === 'output',
        );
        const answer =
          call.callId === undefined
            ? own && { seq: row.seq, at: row.at, output: own }
            : answers.get(call.callId);
        const reading = readCall(call);
        return {
          seq: row.seq,
          at: row.at,
          ...reading,
          // A browser step is about the page it reached, which the browser
          // names in what it gave back.
          ...(reading.action === 'browse'
            ? { subject: pageReached(call, answer?.output.text) }
            : {}),
          callId: call.callId,
          tool: call.tool,
          input: call.input,
          output: answer && {
            seq: answer.seq,
            at: answer.at,
            text: answer.output.text,
            failed: answer.output.failed,
          },
        };
      });
    }
    const text = row.content
      .filter((one) => one.type === 'message')
      .map((one) => one.text)
      .join('\n');
    return row.kind !== 'msg' || text === ''
      ? []
      : [
          {
            seq: row.seq,
            at: row.at,
            action: 'message',
            check: null,
            subject: null,
            files: [],
            callId: undefined,
            tool: null,
            input: text,
            output: undefined,
          },
        ];
  });
  const last = steps.findLastIndex((step) => step.action === 'message');
  return steps.map((step, index) =>
    index === last ? { ...step, action: 'final_answer' } : step,
  );
}

// ---------------------------------------------------------------- actions

/**
 * Agents' tools that read files or list them: Claude Code's, OpenCode's,
 * Pi's, and the Agent Client Protocol's kinds (Cursor, Antigravity, Grok
 * Build, OpenClaw); and Muse Code's `read_file`.
 */
const READ_TOOLS = /^(?:read|read_file|glob|grep|ls|list)$/i;

/** A tool that reads one file, whose input is that file. */
const READ_ONE = /^read(?:_file)?$/i;

/**
 * A path inside installed packages, where their own documentation is. A
 * virtual environment's `bin/` holds its programs, not packages: running
 * `.venv/bin/python` reads nothing.
 */
const PACKAGE_PATH =
  /(?:^|[\s'"=/])(?:node_modules|site-packages|vendor|\.venv\/lib)\//;

/** The package whose files a path is in: `node_modules/@scope/name`, `site-packages/name`. */
const PACKAGE_IN_PATH =
  /\b(?:node_modules|site-packages|vendor)\/(@[\w.-]+\/[\w.-]+|[\w-][\w.-]*)/;

/** Asking the package manager about a package, and the package it names. */
const PACKAGE_QUERIES: readonly RegExp[] = [
  /^npm\s+view(?:\s+-\S+)*(?:\s+(\S+))?/,
  /^pip3?\s+show(?:\s+-\S+)*(?:\s+(\S+))?/,
];

/**
 * Which of judging's checks ran, by the word in the part of the command a
 * check matched (`npm run lint`, `npx tsc`). Django's system check
 * (`manage.py check`) reads the project's settings and models, none of
 * these: a check whose kind no word names.
 */
const CHECK_WORDS: readonly (readonly [SimulationJourneyCheck, RegExp])[] = [
  ['tests', /\b(?:test|vitest|jest|pytest|rspec)\b/],
  ['build', /\bbuild\b/],
  ['lint', /\b(?:lint|eslint|rubocop|clippy|vet)\b/],
  ['typecheck', /\b(?:tsc|typecheck)\b|(?<!manage\.py\s+)\bcheck\b/],
];

/**
 * Starting the app, calling it, or running code inside it. The journey's
 * alone: judging's checks are what its `checked` fact counts, and starting a
 * server proves nothing there.
 */
const APP_CHECKS: readonly (readonly [SimulationJourneyCheck, RegExp])[] = [
  ['start_app', /^(?:npx\s+)?next\s+dev\b/],
  ['start_app', /^(?:npm|pnpm|yarn)\s+run\s+(?:dev|start)\b/],
  ['start_app', /^npm\s+start\b/],
  ['start_app', /\bmanage\.py\s+runserver\b/],
  ['start_app', /^(?:\S*\/)?uvicorn\b/],
  ['start_app', /^(?:\S*\/)?flask\s+run\b/],
  ['start_app', /^(?:bundle\s+exec\s+)?rails\s+s(?:erver)?\b/],
  ['call_app', /\b(?:curl|wget)\b.*\b(?:localhost|127\.0\.0\.1)\b/],
  ['run_app_code', /\bmanage\.py\s+shell\b/],
  ['run_app_code', /^(?:bin\/)?rails\s+runner\b/],
];

/**
 * A shell write to a project file: `cat >`, `tee`, `sed -i`, `perl -pi`;
 * the first two with the file they write.
 */
const SHELL_WRITES: readonly RegExp[] = [
  /\bcat\s+(?:<<-?\s*['"]?\w+['"]?\s*)?>>?\s*(?!\/dev\/|\/tmp\/)([\w./-]+)/,
  /\btee\s+(?:-a\s+)?(?!\/tmp\/|\/dev\/)([\w./-]+)/,
  /\bsed\s+-i/,
  /\bperl\s+-p?i\b/,
];

/** A command that edits a file in place; the file is its last word. */
const IN_PLACE = /^(?:sed\s+-i|perl\s+-p?i)\b/;

/**
 * The file a heredoc script writes, as agents' Python names it:
 * `open('<file>'`, `p='<file>'`, `Path('<file>')`.
 */
const SCRIPT_FILES: readonly RegExp[] = [
  /\bopen\(\s*['"]([^'"\n]+)['"]/,
  /\bp\s*=\s*['"]([^'"\n]+)['"]/,
  /\bPath\(\s*['"]([^'"\n]+)['"]\s*\)/,
];

/** A patch's input, one changed file a line (`update lib/mailer.ts`). */
const PATCHED = /^(?:add|update|delete) (.+)$/m;

const HEREDOC =
  /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n[ \t]*\2[ \t]*(?=\n|$)/g;

/** A script fed in a heredoc that writes a file, as agents edit with Python. */
const SCRIPT_WRITE = /\bopen\([^)\n]*,\s*['"][wa]\+?['"]|\.write(?:_text)?\(/;

const READS: readonly RegExp[] = [
  /^(?:cat|head|tail|ls|find|rg|grep|wc|pwd)\b/,
  /^sed\s+-n\b/,
  /^git\s+(?:ls-files|status|log|diff|show)\b/,
];

/** What a call did, the check it ran, and what it was about. */
type CallReading = Pick<JourneyStep, 'action' | 'check' | 'subject' | 'files'>;

/**
 * The command a shell call ran, unwrapped from Codex's `bash -lc`; undefined
 * for a call of any other tool. `input` is the whole command; `fullInput`,
 * when there is one, is every argument as JSON (a timeout, a description)
 * and no command.
 */
export function commandOf(call: Call): string | undefined {
  if (!SHELL_TOOLS.has(call.tool.toLowerCase())) return undefined;
  return SHELL_C.test(call.input)
    ? shellWord(call.input.replace(SHELL_C, ''))
    : call.input;
}

function readCall(call: Call): CallReading {
  if (call.tool === SIMULATION_WEB_TOOLS.search) {
    return { action: 'web_search', check: null, subject: null, files: [] };
  }
  if (call.tool === SIMULATION_WEB_TOOLS.fetch) {
    return { action: 'web_fetch', check: null, subject: null, files: [] };
  }
  // The rows name every MCP call `mcp__<server>__<tool>` with a safe server
  // name (session rendering), so the plain split reads it.
  const mcp = mcpCallOf(call.tool, []);
  if (mcp !== undefined) {
    return mcp.server === BROWSER_SERVER
      ? { action: 'browse', check: null, subject: null, files: [] }
      : {
          action: 'mcp_call',
          check: null,
          subject: `${mcp.server} · ${mcp.tool}`,
          files: [],
        };
  }
  const command = commandOf(call);
  if (command !== undefined) return readCommand(command);
  if (isEdit(call)) {
    // An edit tool's input is its file; a patch's, the files it changes.
    return {
      action: 'edit_files',
      check: null,
      subject: PATCHED.exec(call.input)?.[1] ?? call.input,
      files: [],
    };
  }
  if (READ_TOOLS.test(call.tool)) {
    return PACKAGE_PATH.test(call.input)
      ? {
          action: 'read_package_docs',
          check: null,
          subject: PACKAGE_IN_PATH.exec(call.input)?.[1] ?? null,
          files: [],
        }
      : {
          action: 'read_project',
          check: null,
          // A search's or a listing's input is a pattern, not one file.
          subject: READ_ONE.test(call.tool) ? call.input : null,
          files: READ_ONE.test(call.tool) ? projectFiles([call.input]) : [],
        };
  }
  return { action: 'command', check: null, subject: null, files: [] };
}

/** The page Playwright says it showed after a call: `- Page URL: <url>`. */
const PAGE_URL = /^- Page URL: (\S+)/m;

/**
 * The page a browser call reached: the one the browser says it showed
 * after the call, else the address the call was given (`browser_navigate`'s
 * `url`), else none (a call that failed before showing a page).
 */
export function pageReached(
  call: Call,
  output: string | undefined,
): string | null {
  const shown = output === undefined ? undefined : PAGE_URL.exec(output)?.[1];
  if (shown !== undefined) return shown;
  if (/^https?:\/\//i.test(call.input)) return call.input.trim();
  return /"url"\s*:\s*"([^"]+)"/.exec(call.input)?.[1] ?? null;
}

/** `bash -lc` and its kin, as Codex runs every command. */
const SHELL_C = /^(?:\/bin\/)?(?:ba|z)?sh\s+-l?c\s+/;

/**
 * The one shell word a command starts with, unquoted: the script inside
 * `bash -lc '…'`. Codex quotes a script that holds both kinds of quote in
 * pieces (`"…"'…'"…"`), which judging's `unwrapShell` leaves wrapped; read
 * whole, a heredoc's quotes would hide the command after it (measured: a test
 * run after `cat >> … <<'EOF'`).
 */
function shellWord(text: string): string {
  let word = '';
  let index = 0;
  while (index < text.length) {
    const character = text.charAt(index);
    if (character === "'") {
      const end = text.indexOf("'", index + 1);
      if (end < 0) return word + text.slice(index + 1);
      word += text.slice(index + 1, end);
      index = end + 1;
    } else if (character === '"') {
      index += 1;
      while (index < text.length && text.charAt(index) !== '"') {
        const next = text.charAt(index + 1);
        if (text.charAt(index) === '\\' && '"\\$`\n'.includes(next)) {
          word += next;
          index += 2;
        } else {
          word += text.charAt(index);
          index += 1;
        }
      }
      index += 1;
    } else if (character === '\\') {
      word += text.charAt(index + 1);
      index += 2;
    } else if (/\s/.test(character)) {
      return word;
    } else {
      word += character;
      index += 1;
    }
  }
  return word;
}

/**
 * A shell command's action. A heredoc's body is a file's contents or a
 * script, not commands, so only an edit is looked for in it: a README that
 * says `npm run dev` is not the agent starting the app. A command that runs
 * several checks ran the first in `SIMULATION_JOURNEY_CHECKS`' order.
 */
export function readCommand(command: string): CallReading {
  const plain = command.replace(
    HEREDOC,
    (_all, _quote: string, _word: string, rest: string) => `<<${rest}`,
  );
  const segments = segmentsOf(plain).segments.map(withoutPrefix);
  const added = segments.flatMap(addedBy);
  if (added.length > 0) {
    return {
      action: 'install',
      check: null,
      subject: [...new Set(added)].join(', '),
      files: [],
    };
  }
  const ran = new Set(segments.map(checkOf));
  const check = SIMULATION_JOURNEY_CHECKS.find((kind) => ran.has(kind));
  if (check !== undefined) {
    return { action: 'check', check, subject: null, files: [] };
  }
  if (ran.has(null)) {
    return { action: 'check', check: null, subject: null, files: [] };
  }
  if (
    SHELL_WRITES.some((write) => write.test(command)) ||
    (plain !== command && SCRIPT_WRITE.test(command))
  ) {
    return {
      action: 'edit_files',
      check: null,
      subject: writtenBy(command, segments),
      files: [],
    };
  }
  const reads = segments.some((segment) =>
    READS.some((read) => read.test(segment)),
  );
  const query = segments
    .flatMap((segment) => PACKAGE_QUERIES.map((one) => one.exec(segment)))
    .find((match) => match !== null);
  if (query !== undefined || (reads && PACKAGE_PATH.test(plain))) {
    return {
      action: 'read_package_docs',
      check: null,
      subject: query?.[1] ?? PACKAGE_IN_PATH.exec(plain)?.[1] ?? null,
      files: [],
    };
  }
  return reads
    ? {
        action: 'read_project',
        check: null,
        subject: null,
        files: projectFiles(segments.flatMap(openedBy)),
      }
    : { action: 'command', check: null, subject: null, files: [] };
}

/** The commands that open the files they name. */
const OPENS = /^(?:cat|head|tail|wc|sed\s+-n)\s+/;

/** A redirection: `2>&1`, `2>/dev/null`, `&>out.log`. */
const REDIRECTION = /^(?:\d*|&)(?:>>?|<)/;

/** An output redirection whose file is the next word: `2> errors.log`, `&> all.log`. */
const OUTPUT_TO_NEXT = /^(?:\d*|&)>>?$/;

/**
 * The files a segment opens, as it names them: the words after `cat`,
 * `head`, `tail`, `wc`, or `sed -n`, without flags, `sed`'s script,
 * redirections, and globs (`README*`; Next.js routes are folders such as
 * `app/invoices/[id]`, so `[` is not one). Listing and searching (`ls`,
 * `find`, `grep`, `git`) open no file they name.
 */
function openedBy(segment: string): string[] {
  const opener = OPENS.exec(segment);
  if (opener === null) return [];
  const files: string[] = [];
  // `sed -n`'s first word is its script, not a file.
  let script = opener[0].startsWith('sed');
  // The next word is the file an output redirection writes, not one opened.
  let written = false;
  for (const word of wordsOf(segment.slice(opener[0].length))) {
    if (written) {
      written = false;
    } else if (REDIRECTION.test(word) || word.startsWith('-')) {
      // A redirection or a flag.
      written = OUTPUT_TO_NEXT.test(word);
    } else if (script) {
      script = false;
    } else if (!/[*?]/.test(word)) {
      files.push(word);
    }
  }
  return files;
}

/** Shell words, without their quotes. */
function wordsOf(text: string): string[] {
  const words: string[] = [];
  let current: string | undefined;
  let quote: string | undefined;
  for (const character of text) {
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
      else current = (current ?? '') + character;
    } else if (character === "'" || character === '"') {
      quote = character;
      current ??= '';
    } else if (/\s/.test(character)) {
      if (current !== undefined) words.push(current);
      current = undefined;
    } else {
      current = (current ?? '') + character;
    }
  }
  if (current !== undefined) words.push(current);
  return words;
}

/**
 * Paths inside the project, relative to its folder and each once in order:
 * `lib/a.ts` and `/workspace/lib/a.ts` are one file. Any other absolute path
 * (`/tmp/dev.log`) is not the project's.
 */
function projectFiles(paths: readonly string[]): string[] {
  const inside = paths.flatMap((path) => {
    if (path.startsWith(`${SIMULATION_PROJECT_FOLDER}/`)) {
      return [path.slice(SIMULATION_PROJECT_FOLDER.length + 1)];
    }
    return path.startsWith('/') ? [] : [path];
  });
  return [...new Set(inside)];
}

/**
 * The packages an install adds, as the command wrote them (`mailer==2.49.1`):
 * `npm install` alone adds none.
 */
function addedBy(segment: string): string[] {
  return INSTALLERS.flatMap((installer) => {
    const args = installer.exec(segment)?.[1];
    return args === undefined
      ? []
      : args
          .split(/\s+/)
          .filter((arg) => packagesIn(arg).length > 0)
          .map((arg) => arg.replace(/^['"]|['"]$/g, ''));
  });
}

/**
 * Which check a segment runs: one of judging's, else starting or calling the
 * app. Null for one of judging's checks whose kind no word names; undefined
 * when the segment runs no check.
 */
function checkOf(segment: string): SimulationJourneyCheck | null | undefined {
  const matched = CHECKS.map((check) => check.exec(segment)?.[0]).find(
    (text) => text !== undefined,
  );
  if (matched !== undefined) {
    return CHECK_WORDS.find(([, word]) => word.test(matched))?.[0] ?? null;
  }
  return APP_CHECKS.find(([, check]) => check.test(segment))?.[0];
}

/**
 * The file a shell write wrote: a `cat >` or `tee` target, the last word of
 * a `sed -i`, or the file a heredoc script opens. Null when none of them
 * names one.
 */
function writtenBy(
  command: string,
  segments: readonly string[],
): string | null {
  const target = SHELL_WRITES.map((write) => write.exec(command)?.[1]).find(
    (file) => file !== undefined,
  );
  if (target !== undefined) return target;
  const inPlace = segments.find((segment) => IN_PLACE.test(segment));
  if (inPlace !== undefined) return inPlace.trim().split(/\s+/).at(-1) ?? null;
  return (
    SCRIPT_FILES.map((file) => file.exec(command)?.[1]).find(
      (file) => file !== undefined,
    ) ?? null
  );
}

/**
 * What runs, without what leads into it: a subshell's bracket, a loop's
 * keyword, environment assignments (`MAILER_API_KEY=… npx next dev`).
 */
export function withoutPrefix(segment: string): string {
  return segment.replace(
    /^(?:[({]\s*|(?:until|while|if|then|do|else|time|exec|eval)\s+|\w+=(?:"[^"]*"|'[^']*'|\S*)\s+)*/,
    '',
  );
}

// ---------------------------------------------------------------- stages

const EXPERIENCE_STAGES: readonly SimulationJourneyStage[] = [
  'understand',
  'research',
  'install',
  'build',
  'verify',
  'finish',
];

/** The stage each action's rule names; null: the step joins the one before it. */
const RULES: Readonly<
  Record<SimulationJourneyAction, SimulationJourneyStage | null>
> = {
  install: 'install',
  check: 'verify',
  edit_files: 'build',
  web_search: 'research',
  web_fetch: 'research',
  browse: 'research',
  mcp_call: null,
  read_package_docs: 'research',
  read_project: 'understand',
  command: null,
  message: null,
  final_answer: null,
};

export interface PlacedStep {
  readonly step: JourneyStep;
  readonly stage: SimulationJourneyStage;
}

export interface Placement {
  /** The stages a run has, in order. */
  readonly stages: readonly SimulationJourneyStage[];
  /** Each step, in order, with its stage. */
  readonly placed: readonly PlacedStep[];
}

export function placeSteps(steps: readonly JourneyStep[]): Placement {
  const rules = steps.map((step) => RULES[step.action]);
  const lastVerify = rules.lastIndexOf('verify');

  let previous: SimulationJourneyStage | undefined;
  const placed = steps.map((step, index): PlacedStep => {
    const stage =
      step.action === 'final_answer' || (lastVerify >= 0 && index > lastVerify)
        ? 'finish'
        : (rules[index] ?? previous ?? 'understand');
    previous = stage;
    return { step, stage };
  });
  return { stages: EXPERIENCE_STAGES, placed };
}

export type StepGroup = readonly [JourneyStep, ...JourneyStep[]];

/** One stretch of consecutive steps in one stage, its steps collapsed. */
export interface StageEntry {
  readonly stage: SimulationJourneyStage;
  /** The stage left to come here; null for the stage's first entry. */
  readonly after: SimulationJourneyStage | null;
  /** Each group is one step as shown: consecutive steps of one action. */
  readonly groups: readonly [StepGroup, ...StepGroup[]];
}

/**
 * The walk through the stages, in the order the agent took it. The agent's
 * messages are not shown (the final answer is its own action): they were
 * placed with the rest, and leave no entry and no step behind. Consecutive steps of one action in an entry are shown as one,
 * except web steps, each its own page or search, failed steps, each its own
 * failure, and checks of different kinds.
 */
export function entriesOf(placed: readonly PlacedStep[]): StageEntry[] {
  const entries: StageEntry[] = [];
  const entered = new Set<SimulationJourneyStage>();
  let entry: { stage: SimulationJourneyStage; groups: StepGroup[] } | undefined;
  let group: [JourneyStep, ...JourneyStep[]] | undefined;
  for (const { step, stage } of placed) {
    if (step.action === 'message') continue;
    if (entry?.stage !== stage) {
      group = [step];
      const groups: [StepGroup, ...StepGroup[]] = [group];
      entries.push({
        stage,
        after: entered.has(stage) ? (entry?.stage ?? null) : null,
        groups,
      });
      entry = { stage, groups };
      entered.add(stage);
      continue;
    }
    const last = group?.at(-1);
    if (group !== undefined && last !== undefined && joins(last, step)) {
      group.push(step);
    } else {
      group = [step];
      entry.groups.push(group);
    }
  }
  return entries;
}

function joins(last: JourneyStep, step: JourneyStep): boolean {
  return (
    last.action === step.action &&
    last.check === step.check &&
    // Browser and MCP steps join only while on one page, or one tool.
    ((step.action !== 'browse' && step.action !== 'mcp_call') ||
      last.subject === step.subject) &&
    step.action !== 'web_search' &&
    step.action !== 'web_fetch' &&
    last.output?.failed !== true &&
    step.output?.failed !== true
  );
}
