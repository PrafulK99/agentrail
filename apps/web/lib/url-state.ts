'use client';

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useSearchParams } from 'next/navigation';

const SEARCH_DEBOUNCE_MS = 300;

// A shallow write moves the address bar without asking Next to navigate.
// Next treats a replaceState that lacks its history marker as a traversal,
// and that traversal reloads the page. Keeping the marker skips that.
type ShallowOverride = {
  readonly seq: number;
  readonly pathname: string;
  readonly baseNextSearch: string;
};

let latestNext = { pathname: '', search: '' };
let shallowSeq = 0;
let shallowOverride: ShallowOverride | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function handlePopState() {
  const pathname = window.location.pathname;
  shallowSeq += 1;
  shallowOverride = {
    seq: shallowSeq,
    pathname,
    baseNextSearch: latestNext.pathname === pathname ? latestNext.search : '',
  };
  emit();
}

function subscribe(onStoreChange: () => void) {
  listeners.add(onStoreChange);
  window.addEventListener('popstate', handlePopState);
  return () => {
    listeners.delete(onStoreChange);
    window.removeEventListener('popstate', handlePopState);
  };
}

function markedHistoryState(): object {
  const current = (window.history as { state: unknown }).state;
  if (current === null || typeof current !== 'object') return { __NA: true };
  const state: Record<string, unknown> = {};
  for (const key of Object.keys(current))
    state[key] = Reflect.get(current, key);
  state.__NA = true;
  return state;
}

function currentOverride(): ShallowOverride | null {
  return shallowOverride;
}

function replaceSearchParams(
  pathname: string,
  changes: Record<string, string | undefined>,
) {
  const next = new URLSearchParams(window.location.search);
  for (const [name, value] of Object.entries(changes)) {
    if (value) next.set(name, value);
    else next.delete(name);
  }
  const query = next.toString();
  const url = query ? `${pathname}?${query}` : pathname;
  window.history.replaceState(markedHistoryState(), '', url);
  shallowSeq += 1;
  shallowOverride = {
    seq: shallowSeq,
    pathname,
    baseNextSearch: latestNext.pathname === pathname ? latestNext.search : '',
  };
  emit();
}

// List filters live in the URL so a filtered view can be shared and survives
// a reload. Reads the current query at call time, so the updater is stable.
export function useReplaceSearchParams() {
  return useCallback((changes: Record<string, string | undefined>) => {
    replaceSearchParams(window.location.pathname, changes);
  }, []);
}

// The query string the screen should read. Next's search params stay put
// across a shallow write, so a shallow write wins for the current pathname
// and base Next query — including for components that mount after the write —
// until Next navigates to a new pathname or search string.
export function useLocationSearch() {
  const pathname =
    typeof window === 'undefined' ? '' : window.location.pathname;
  const next = useSearchParams();
  const nextSearch = next.toString();
  useEffect(() => {
    latestNext = { pathname, search: nextSearch };
  }, [pathname, nextSearch]);
  const override = useSyncExternalStore(subscribe, currentOverride, () => null);
  const search =
    override !== null &&
    override.pathname === pathname &&
    override.baseNextSearch === nextSearch &&
    typeof window !== 'undefined'
      ? window.location.search.replace(/^\?/, '')
      : nextSearch;
  return useMemo(() => new URLSearchParams(search), [search]);
}

// The field updates immediately. The URL, and the read it drives, wait.
export function useDebouncedSearch(
  committed: string,
  commit: (value: string) => void,
) {
  const [draft, setDraft] = useState(committed);
  const [seen, setSeen] = useState(committed);
  const commitRef = useRef(commit);
  useEffect(() => {
    commitRef.current = commit;
  }, [commit]);
  if (committed !== seen) {
    setSeen(committed);
    setDraft(committed);
  }
  useEffect(() => {
    if (draft === committed) return;
    const timer = window.setTimeout(
      () => commitRef.current(draft),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [draft, committed]);
  return [draft, setDraft] as const;
}
