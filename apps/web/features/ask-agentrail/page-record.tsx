'use client';

import { createContext, useContext, useEffect } from 'react';
import type { PageContext } from '@agentrail/contracts';

/** The one record a page is about, as a question from it carries it. */
export type PageRecord = NonNullable<PageContext['record']>;

export const PageRecordContext = createContext<
  (record: PageRecord | null) => void
>(() => undefined);

/**
 * A page about one record (a run, a recommendation, a workflow, a readiness
 * scan) tells the chat while it is open, so "this run" in a
 * question from it means that record.
 */
export function useChatPageRecord(record: PageRecord | null) {
  const setRecord = useContext(PageRecordContext);
  const kind = record?.kind;
  const id = record?.id;
  const name = record?.name;
  useEffect(() => {
    setRecord(
      kind === undefined || id === undefined || name === undefined
        ? null
        : { kind, id, name },
    );
    return () => setRecord(null);
  }, [setRecord, kind, id, name]);
}
