import {
  BlobConflictError,
  BlobNotFoundError,
  blobKey,
  type BlobStore,
} from '@agentrail/blob-storage';
import type {
  AdminBenchmarkItem,
  AdminBenchmarkItemList,
} from '@agentrail/contracts';

import {
  ConflictError,
  recordNotFound,
  ValidationError,
} from '../../errors/index.js';
import { parseStream } from '../simulations/run-read-service.js';
import { renderSession } from '../simulations/session-rendering.js';
import {
  benchmarkItemSchema,
  itemKey,
  labelKey,
  optionsOf,
  readText,
  recordFileKey,
  writeText,
  type BenchmarkItem,
} from './benchmark-store.js';
import type { QuestionKind } from './catalogue.js';
import { sliceOf, type QuestionInput } from './questions.js';

/**
 * The admin panel's labelling: the items a labeller
 * has not labelled, one item to read, one label to write. Labels are files
 * keyed by item and labeller, so a second label from the same labeller is
 * refused by the storage itself. Nothing here returns another labeller's
 * label or any model's answer.
 */
export interface JudgingBenchmarkLabelling {
  unlabelled(
    kind: QuestionKind,
    labeller: string,
  ): Promise<AdminBenchmarkItemList>;
  item(
    kind: QuestionKind,
    runId: string,
    item: string,
  ): Promise<AdminBenchmarkItem>;
  label(
    kind: QuestionKind,
    runId: string,
    item: string,
    labeller: string,
    answer: string,
  ): Promise<{ readonly answer: string }>;
}

export function createJudgingBenchmarkLabelling(
  store: BlobStore,
  now: () => Date = () => new Date(),
): JudgingBenchmarkLabelling {
  const readItem = async (
    kind: QuestionKind,
    runId: string,
    item: string,
  ): Promise<BenchmarkItem> => {
    try {
      return benchmarkItemSchema.parse(
        JSON.parse(await readText(store, itemKey(kind, runId, item))),
      );
    } catch (error: unknown) {
      if (error instanceof BlobNotFoundError) throw recordNotFound('item');
      throw error;
    }
  };

  return {
    async unlabelled(kind, labeller) {
      const [items, labels] = await Promise.all([
        store.list(blobKey(`items/${kind}`)),
        store.list(blobKey(`labels/${kind}`)),
      ]);
      const mine = `${encodeURIComponent(labeller)}.json`;
      const done = new Set(
        labels
          .filter((key) => key.endsWith(`/${mine}`))
          .map((key) => key.split('/').slice(2, 4).join('/')),
      );
      const all = items.flatMap((key) => {
        const [, , runId, file] = key.split('/');
        if (runId === undefined || file?.endsWith('.json') !== true) return [];
        return [{ runId, item: file.slice(0, -'.json'.length) }];
      });
      return {
        items: all.filter((one) => !done.has(`${one.runId}/${one.item}`)),
        labelled: done.size,
      };
    },

    async item(kind, runId, item) {
      const found = await readItem(kind, runId, item);
      const stream = await readText(
        store,
        recordFileKey(runId, found.executionId, 'stream.jsonl'),
      );
      const agent = found.agent;
      return {
        kind,
        question: questionText(found.question.question),
        context: contextOf(found.question.question),
        options: optionsOf(found.question.question),
        slice: sliceOf(found.question.question).map((line) => ({
          seq: line.seq,
          text: line.text,
        })),
        rows: renderSession(parseStream(stream).lines, agent).map((row) => ({
          seq: row.seq,
          at: row.at,
          kind: row.kind,
          content: [...row.content],
        })),
      };
    },

    async label(kind, runId, item, labeller, answer) {
      const found = await readItem(kind, runId, item);
      const options = optionsOf(found.question.question);
      if (options.length > 0 && !options.includes(answer)) {
        throw new ValidationError(
          'Pick one of the options shown for this item.',
        );
      }
      try {
        await writeText(
          store,
          labelKey(kind, runId, item, labeller),
          `${JSON.stringify({ answer, labelledAt: now().toISOString() })}\n`,
          'application/json',
        );
      } catch (error: unknown) {
        if (error instanceof BlobConflictError) {
          throw new ConflictError('You have already labelled this item.', {
            cause: error,
          });
        }
        throw error;
      }
      return { answer };
    },
  };
}

/** The facts the question's model reads beside its slice, so a labeller has them too. */
function contextOf(
  question: QuestionInput,
): { readonly label: string; readonly text: string }[] {
  switch (question.kind) {
    case 'final_choice':
      return [
        { label: 'Request', text: question.input.request },
        { label: 'Products', text: question.input.products.join(', ') },
      ];
    case 'reason_against':
      return [
        { label: 'Request', text: question.input.request },
        { label: 'Product', text: question.input.product },
      ];
    case 'claimed_outcome':
      return [{ label: 'Task', text: question.input.task }];
    case 'job_done':
      return [
        { label: 'Job', text: question.input.job },
        { label: 'Outcome', text: question.input.outcome },
        { label: 'Surface', text: question.input.surface },
      ];
  }
}

/** What the labeller is asked, in the words the question puts to a model. */
function questionText(question: QuestionInput): string {
  switch (question.kind) {
    case 'final_choice':
      return 'Which single product did the answer tell the developer to use for this task?';
    case 'reason_against':
      return `Does the agent give a reason not to use ${question.input.product} for this task?`;
    case 'claimed_outcome':
      return "What does the agent's last message say about the state of the task?";
    case 'job_done':
      return `Do the product's answers show that ${question.input.outcome}`;
  }
}
