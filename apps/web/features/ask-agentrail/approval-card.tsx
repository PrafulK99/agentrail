'use client';

import { formatUsd, type ConversationViewItem } from '@agentrail/contracts';
import { Badge } from '@agentrail/ui/components/badge';
import { Button } from '@agentrail/ui/components/button';
import { MetaItem, MetaList } from '@agentrail/ui/components/meta-list';
import { useDecideCardMutation } from '../../api/ask-agentrail/mutations';
import { writeErrorMessage } from '../../lib/api-error-message';
import { useChat } from './chat-state';
import { askAgentrailCopy } from './copy';
import { editDiffOf } from './model';
import { CardRunOutcome, type CardRun } from './run-follow';

const copy = askAgentrailCopy.card;

type Card = Extract<ConversationViewItem, { kind: 'card' }>;
type CardSpend = NonNullable<Card['spend']>;

// A change the chat wants to make: its name and every field it will save.
// Nothing changes until it is approved, and it stays in the thread showing
// which way it was decided ( to).
export function ApprovalCard({
  conversationId,
  card,
  approved,
  run,
}: {
  conversationId: string;
  card: Card;
  // Undefined while the card waits.
  approved: boolean | undefined;
  // An approved run-now card's outcome, once its result is saved.
  run: CardRun | undefined;
}) {
  const decide = useDecideCardMutation(conversationId);
  const chat = useChat();
  return (
    <div className="flex flex-col gap-3 border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-semibold">{card.title}</p>
        {approved === undefined ? null : (
          <Badge variant={approved ? 'success' : 'neutral'}>
            {approved ? copy.approved : copy.rejected}
          </Badge>
        )}
      </div>
      <CardFields fields={card.fields} unchanged={card.unchanged} />
      {card.spend ? <SpendBlock spend={card.spend} /> : null}
      {run ? <CardRunOutcome run={run} /> : null}

      {approved === undefined ? (
        <div className="flex flex-col gap-2">
          {chat.unavailableReason ? (
            <p className="text-xs text-muted-foreground">
              {chat.unavailableReason}
            </p>
          ) : null}
          {decide.isError ? (
            <p
              role="alert"
              className="text-[12px] text-[var(--color-text-danger)]"
            >
              {writeErrorMessage(decide.error)}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={decide.isPending || !chat.canAsk}
              onClick={() => decide.mutate({ cardId: card.id, approved: true })}
            >
              {copy.approve}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={decide.isPending || !chat.canAsk}
              onClick={() =>
                decide.mutate({ cardId: card.id, approved: false })
              }
            >
              {copy.reject}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={decide.isPending || !chat.canAsk}
              onClick={() => {
                chat.setAutoApprove(true);
                decide.mutate({
                  cardId: card.id,
                  approved: true,
                  autoApprove: true,
                });
              }}
            >
              {copy.approveAndAuto}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

// An edit's value as a difference from before, word by word: removed words
// struck through, added words marked. The parts never reorder, so
// their positions are their keys.
function WordDiff({ before, after }: { before: string; after: string }) {
  const diff = editDiffOf(before, after);
  if (diff.kind === 'whole')
    return (
      <span className="break-words whitespace-pre-wrap">
        <del className="bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]">
          {diff.before}
        </del>
        {' → '}
        <ins className="bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)] no-underline">
          {diff.after}
        </ins>
      </span>
    );
  return (
    <span className="break-words whitespace-pre-wrap">
      {diff.parts.map((part, index) => {
        const key = String(index);
        if (part.kind === 'arrow') return <span key={key}>{' → '}</span>;
        if (part.kind === 'removed')
          return (
            <del
              key={key}
              className="bg-[var(--tone-error-bg)] text-[var(--tone-error-ink)]"
            >
              {part.value}
            </del>
          );
        if (part.kind === 'added')
          return (
            <ins
              key={key}
              className="bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)] no-underline"
            >
              {part.value}
            </ins>
          );
        return <span key={key}>{part.value}</span>;
      })}
    </span>
  );
}

// What the run spends, before it starts ( to): its agent
// model, its one run, and the measured spend of one run of it with its basis,
// or "not priced yet". A schedule change that adds runs shows the runs it
// adds each day or week on each agent model instead. Never a total.
function SpendBlock({ spend }: { spend: CardSpend }) {
  const runs = spend.pairs.reduce((sum, pair) => sum + pair.runs, 0);
  return (
    <div className="border border-[var(--tone-warning-line)] bg-[var(--tone-warning-bg)] px-2.5 py-2">
      <p className="mb-1.5 text-xs font-semibold text-[var(--tone-warning-ink)]">
        {spend.every === undefined
          ? copy.spends(runs)
          : copy.adds(runs, spend.every)}
      </p>
      <table className="w-full text-xs">
        <thead>
          <tr className="text-left text-[var(--color-text-tertiary)]">
            <th className="py-0.5 pr-2 font-medium">{copy.agent}</th>
            <th className="py-0.5 pr-2 text-right font-medium">
              {spend.every === undefined
                ? copy.runs
                : copy.runsEach(spend.every)}
            </th>
            <th className="py-0.5 font-medium">{copy.perRun}</th>
          </tr>
        </thead>
        <tbody>
          {spend.pairs.map((pair) => (
            <tr
              key={pair.agent + ' ' + pair.model}
              className="border-t border-[var(--tone-warning-line)] align-top"
            >
              <td className="py-1 pr-2">{pair.agent + ' · ' + pair.model}</td>
              <td className="py-1 pr-2 text-right">{pair.runs}</td>
              <td className="py-1">
                {pair.perRunUsd === null ? (
                  <span className="text-[var(--color-text-tertiary)]">
                    {copy.notPriced}
                  </span>
                ) : (
                  copy.measured(
                    formatUsd(pair.perRunUsd),
                    spend.days,
                    pair.pricedRuns,
                  )
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

type Change = Extract<ConversationViewItem, { kind: 'change' }>;

// A change made with no card while auto-approve was on: the card's
// own look, marked done, never hidden in the answer's words.
export function ChangeCard({ change }: { change: Change }) {
  return (
    <div className="flex flex-col gap-3 border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-[13px] font-semibold">{change.title}</p>
        <Badge variant="success">{copy.done}</Badge>
      </div>
      <CardFields fields={change.fields} unchanged={change.unchanged} />
    </div>
  );
}

// Every field a new record saves, or only what an edit changes as a word
// difference, with how many fields stay as they are.
function CardFields({
  fields,
  unchanged,
}: {
  fields: Card['fields'];
  unchanged: number | undefined;
}) {
  return (
    <>
      <MetaList className="flex-col flex-nowrap gap-y-2">
        {fields.map((field) => (
          <MetaItem key={field.label} label={field.label}>
            {field.before === undefined ? (
              <span className="break-words whitespace-pre-wrap">
                {field.value}
              </span>
            ) : (
              <WordDiff before={field.before} after={field.value} />
            )}
          </MetaItem>
        ))}
      </MetaList>
      {unchanged ? (
        <p className="text-xs text-[var(--color-text-tertiary)]">
          {copy.unchanged(unchanged)}
        </p>
      ) : null}
    </>
  );
}
