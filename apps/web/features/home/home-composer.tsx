'use client';

import {
  useContext,
  useEffect,
  useId,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUp, Square } from 'lucide-react';
import { Kbd } from '@agentrail/ui/components/kbd';
import { cn } from '@agentrail/ui/lib/utils';
import { useStopMutation } from '../../api/ask-agentrail/mutations';
import { writeErrorMessage } from '../../lib/api-error-message';
import { OrganizationContext } from '../../lib/organization-context';
import { organizationCapabilities } from '../../lib/destinations';
import { contextCopy } from '../context/copy';
import { commandSearchCopy } from '../command-search/copy';
import {
  filterCommandDestinations,
  visibleCommandDestinations,
  type CommandDestination,
  type CommandDestinationGroup,
} from '../command-search/destinations';
import { settingsCopy } from '../settings/copy';
import { homeCopy } from './copy';
import { HomePeek } from './home-mascot';
import { matchHomeCommands, type HomeCommand } from './model';

type ComposerMode = 'ask' | 'search';

const copy = homeCopy.composer;

type ComposerKey =
  'search' | 'ask' | 'dismiss' | 'next' | 'previous' | 'commit';

// Tab in an empty field, or while a slash menu is open, searches pages.
// A question keeps Tab as a way to leave the field.
function composerKeyAction(
  event: KeyboardEvent<HTMLInputElement>,
  state: {
    mode: ComposerMode;
    value: string;
    listOpen: boolean;
    count: number;
  },
): ComposerKey | null {
  switch (event.key) {
    case 'Tab':
      if (event.shiftKey || state.mode === 'search') return null;
      if (state.value.length > 0 && !state.value.startsWith('/')) return null;
      event.preventDefault();
      return 'search';
    case 'ArrowDown':
    case 'ArrowUp':
      if (!state.listOpen || state.count === 0) return null;
      event.preventDefault();
      return event.key === 'ArrowDown' ? 'next' : 'previous';
    case 'Enter':
      event.preventDefault();
      return 'commit';
    case 'Escape':
      if (state.mode === 'search') {
        event.preventDefault();
        return 'ask';
      }
      if (state.listOpen) {
        event.preventDefault();
        return 'dismiss';
      }
      return null;
    default:
      return null;
  }
}

function canSendPrompt(
  mode: ComposerMode,
  value: string,
  sending: boolean,
  canAsk: boolean,
  answering: boolean,
) {
  return (
    mode === 'ask' &&
    value.trim().length > 0 &&
    !value.startsWith('/') &&
    !sending &&
    canAsk &&
    !answering
  );
}

function composerHint(mode: ComposerMode, listOpen: boolean) {
  if (mode === 'search') return copy.searchHint;
  if (listOpen) return copy.slashHint;
  return copy.askHint;
}

const hintKbdClassName =
  'h-[18px] min-w-[18px] rounded-[3px] border-border bg-muted px-1 font-sans text-[11px] font-normal text-muted-foreground';

const searchGroupLabel: Record<CommandDestinationGroup, string> = {
  go: commandSearchCopy.go,
  setup: contextCopy.setup,
  organization: contextCopy.organization,
  personal: settingsCopy.personal,
};

const commandGroupLabel = {
  go: homeCopy.commands.go,
  insights: homeCopy.commands.insights,
  activity: homeCopy.commands.activity,
} as const;

function composerResults(
  mode: ComposerMode,
  value: string,
  destinations: readonly CommandDestination[],
) {
  if (mode === 'search') {
    const pages = filterCommandDestinations(destinations, value);
    return { wantsList: true, commands: [], pages, count: pages.length };
  }
  if (!value.startsWith('/')) {
    return { wantsList: false, commands: [], pages: [], count: 0 };
  }
  const commands = matchHomeCommands(value);
  return { wantsList: true, commands, pages: [], count: commands.length };
}

export function HomeComposer({
  value,
  onValueChange,
  onSubmit,
  sending,
  canAsk,
  unavailableReason,
  refusal = null,
  stop = null,
  flashKey,
  inputRef,
}: {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: (prompt: string) => void;
  // A question is on its way: the field keeps it until it is asked.
  sending: boolean;
  canAsk: boolean;
  unavailableReason: string | null;
  // The API refused the question. Shown in its words; the field keeps it.
  refusal?: string | null;
  // An answer is being written in the conversation on this page.
  stop?: { conversationId: string } | null;
  flashKey: number;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const router = useRouter();
  const organizationContext = useContext(OrganizationContext);
  const listId = useId();
  const hintId = useId();
  const [mode, setMode] = useState<ComposerMode>('ask');
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  const destinations = visibleCommandDestinations(
    organizationCapabilities(organizationContext, { withAdmin: true }),
  );
  const { wantsList, commands, pages, count } = composerResults(
    mode,
    value,
    destinations,
  );
  const listOpen = focused && !dismissed && wantsList;
  const selected = listOpen && count > 0 ? Math.min(active, count - 1) : -1;
  const filled = value.trim().length > 0;
  const canSend = canSendPrompt(mode, value, sending, canAsk, stop !== null);

  useEffect(() => {
    if (selected < 0) return;
    document
      .getElementById(`${listId}-option-${selected}`)
      ?.scrollIntoView({ block: 'nearest' });
  }, [listId, selected]);

  function changeValue(next: string) {
    onValueChange(next);
    setActive(0);
    setDismissed(false);
  }

  function changeMode(next: ComposerMode) {
    setMode(next);
    setActive(0);
    setDismissed(false);
    inputRef.current?.focus();
  }

  function choose(index: number) {
    const destination = mode === 'search' ? pages[index] : commands[index];
    if (destination) router.push(destination.href);
  }

  function submit() {
    const prompt = value.trim();
    if (!canSend) return;
    onSubmit(prompt);
  }

  function move(delta: number) {
    const last = Math.max(count - 1, 0);
    setActive((current) =>
      Math.min(Math.max(Math.min(current, last) + delta, 0), last),
    );
  }

  function commit() {
    if (selected >= 0) choose(selected);
    else submit();
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    const action = composerKeyAction(event, { mode, value, listOpen, count });
    if (action === null) return;
    const run: Record<ComposerKey, () => void> = {
      search: () => {
        onValueChange(value.startsWith('/') ? value.slice(1).trim() : value);
        changeMode('search');
      },
      ask: () => changeMode('ask'),
      dismiss: () => setDismissed(true),
      next: () => move(1),
      previous: () => move(-1),
      commit,
    };
    run[action]();
  }

  const hint = composerHint(mode, listOpen);

  return (
    <div className="group/ask relative z-10 w-full">
      <HomePeek />
      <div
        className={cn(
          'relative flex h-[116px] flex-col rounded-[4px] border border-border bg-card px-[18px] pt-3.5 pb-3 shadow-[var(--shadow-popover)] transition-[border-color,box-shadow] duration-200',
          'focus-within:border-foreground focus-within:shadow-[var(--shadow-popover)]',
        )}
      >
        {flashKey > 0 ? (
          <span
            key={flashKey}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 motion-safe:animate-composer-flash"
          />
        ) : null}
        <input
          ref={inputRef}
          role="combobox"
          aria-label={mode === 'ask' ? copy.label : copy.searchLabel}
          aria-describedby={hintId}
          aria-expanded={listOpen}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            selected >= 0 ? `${listId}-option-${selected}` : undefined
          }
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={
            mode === 'ask' ? copy.askPlaceholder : copy.searchPlaceholder
          }
          onChange={(event) => changeValue(event.target.value)}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className="h-6 w-full bg-transparent text-[15px] text-foreground outline-none placeholder:text-[var(--color-text-tertiary)]"
        />
        <ComposerBar
          mode={mode}
          stop={stop}
          filled={filled}
          canAsk={canAsk}
          sending={sending}
          onCommit={commit}
        />
      </div>
      <ComposerNotice refusal={refusal} unavailableReason={unavailableReason} />
      <span id={hintId} className="sr-only">
        {hint}
      </span>
      {listOpen ? (
        <ComposerList
          listId={listId}
          mode={mode}
          commands={commands}
          pages={pages}
          selected={selected}
          onHover={setActive}
          onChoose={choose}
        />
      ) : null}
    </div>
  );
}

function ComposerBar({
  mode,
  stop,
  filled,
  canAsk,
  sending,
  onCommit,
}: {
  mode: ComposerMode;
  stop: { conversationId: string } | null;
  filled: boolean;
  canAsk: boolean;
  sending: boolean;
  onCommit: () => void;
}) {
  return (
    <div className="mt-auto flex items-center gap-2">
      {mode === 'ask' ? <AskHints /> : <SearchHints />}
      {mode === 'ask' ? (
        <AskAction
          stop={stop}
          filled={filled}
          canAsk={canAsk}
          sending={sending}
          onCommit={onCommit}
        />
      ) : null}
    </div>
  );
}

function AskHints() {
  return (
    <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-muted-foreground">
      <Kbd className={hintKbdClassName}>{copy.slash}</Kbd>
      {copy.commands}
      <Kbd className={cn(hintKbdClassName, 'ml-1.5 min-w-[30px]')}>
        {copy.tab}
      </Kbd>
      {copy.search}
    </p>
  );
}

function SearchHints() {
  return (
    <p className="flex min-w-0 flex-1 items-center gap-1.5 text-[12px] text-muted-foreground">
      <Kbd className={cn(hintKbdClassName, 'min-w-[30px]')}>{copy.escape}</Kbd>
      {copy.ask}
    </p>
  );
}

function AskAction({
  stop,
  filled,
  canAsk,
  sending,
  onCommit,
}: {
  stop: { conversationId: string } | null;
  filled: boolean;
  canAsk: boolean;
  sending: boolean;
  onCommit: () => void;
}) {
  if (stop) return <StopAnswer conversationId={stop.conversationId} />;
  return (
    <SendButton
      filled={filled && canAsk}
      sending={sending}
      onClick={onCommit}
    />
  );
}

function ComposerNotice({
  refusal,
  unavailableReason,
}: {
  refusal: string | null;
  unavailableReason: string | null;
}) {
  if (refusal)
    return (
      <p role="alert" className="mt-2 text-xs text-[var(--color-text-danger)]">
        {refusal}
      </p>
    );
  if (!unavailableReason) return null;
  return (
    <p role="status" className="mt-2 text-xs text-muted-foreground">
      {unavailableReason}
    </p>
  );
}

function StopAnswer({ conversationId }: { conversationId: string }) {
  const stop = useStopMutation(conversationId);
  return (
    <>
      {stop.isError ? (
        <p
          role="alert"
          className="min-w-0 truncate text-xs text-[var(--color-text-danger)]"
        >
          {writeErrorMessage(stop.error)}
        </p>
      ) : null}
      <button
        type="button"
        aria-label={copy.stop}
        disabled={stop.isPending}
        onClick={() => stop.mutate()}
        className="flex size-8 shrink-0 items-center justify-center rounded-[4px] bg-primary text-primary-foreground transition-colors hover:bg-[var(--color-bg-accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
      >
        <Square aria-hidden="true" className="size-3.5 fill-current" />
      </button>
    </>
  );
}

function SendButton({
  filled,
  sending,
  onClick,
}: {
  filled: boolean;
  sending: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={copy.send}
      aria-busy={sending}
      disabled={!filled || sending}
      onClick={onClick}
      className={cn(
        'flex size-8 shrink-0 items-center justify-center rounded-[4px] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-default',
        filled
          ? 'bg-primary text-primary-foreground hover:bg-[var(--color-bg-accent-hover)]'
          : 'bg-muted text-muted-foreground',
      )}
    >
      <ArrowUp aria-hidden="true" className="size-[15px]" />
    </button>
  );
}

function ComposerList({
  listId,
  mode,
  commands,
  pages,
  selected,
  onHover,
  onChoose,
}: {
  listId: string;
  mode: ComposerMode;
  commands: HomeCommand[];
  pages: CommandDestination[];
  selected: number;
  onHover: (index: number) => void;
  onChoose: (index: number) => void;
}) {
  const empty = mode === 'search' ? pages.length === 0 : commands.length === 0;
  const optionProps = (index: number) => ({
    id: `${listId}-option-${index}`,
    role: 'option' as const,
    'aria-selected': index === selected,
    onMouseDown: (event: { preventDefault: () => void }) =>
      event.preventDefault(),
    onMouseMove: () => onHover(index),
    onClick: () => onChoose(index),
    className: cn(
      'flex h-9 w-full items-center gap-2.5 rounded-[4px] px-2.5 text-left text-[13px] text-foreground',
      index === selected && 'bg-muted',
    ),
  });
  return (
    <div className="absolute inset-x-0 top-[calc(100%+6px)] z-20 rounded-[4px] border border-border bg-card p-1 shadow-[var(--shadow-popover)] motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-top-1 motion-safe:duration-150">
      <div
        id={listId}
        role="listbox"
        aria-label={mode === 'search' ? copy.pages : copy.commands}
        className="max-h-72 overflow-y-auto"
      >
        {empty ? (
          <p role="status" className="px-3 py-2.5 text-[13px] text-foreground">
            {mode === 'search' ? copy.noPages : homeCopy.commands.empty}
          </p>
        ) : mode === 'search' ? (
          pages.map((page, index) => (
            <button key={page.href} type="button" {...optionProps(index)}>
              <page.icon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate">{page.label}</span>
              <span className="shrink-0 text-[12px] text-muted-foreground">
                {searchGroupLabel[page.group]}
              </span>
            </button>
          ))
        ) : (
          commands.map((command, index) => (
            <button key={command.href} type="button" {...optionProps(index)}>
              <command.icon
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate">{command.label}</span>
              <span className="shrink-0 text-[12px] text-muted-foreground">
                {commandGroupLabel[command.group]}
              </span>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
