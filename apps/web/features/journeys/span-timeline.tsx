'use client';

import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { ChevronRight, TriangleAlert } from 'lucide-react';
import { cn } from '@agentrail/ui/lib/utils';

export type TimelineNodeRole = 'journey' | 'surface' | 'request';
export type TimelineNodeStatus = 'ok' | 'failed';

export interface TimelineNode {
  id: string;
  name: string;
  role: TimelineNodeRole;
  status: TimelineNodeStatus;
  /** Offset in milliseconds from the start of the journey. */
  startMs: number;
  /** End offset in milliseconds from the start of the journey. */
  endMs: number;
  detail?: string;
  icon?: ReactNode;
  dimmed?: boolean;
  children?: TimelineNode[];
}

export interface SpanTimelineProps {
  root: TimelineNode;
  title: string;
  columnHeading: string;
  leadingIcon?: ReactNode;
  selectedId?: string | null;
  playheadMs?: number | null;
  footer?: ReactNode;
  className?: string;
  onSelect?: (id: string) => void;
  onCollapsedChange?: (collapsedIds: string[]) => void;
}

interface FlatRow {
  node: TimelineNode;
  depth: number;
  parentId: string | null;
  hasChildren: boolean;
  isCollapsed: boolean;
}

function flattenVisibleRows(
  root: TimelineNode,
  collapsed: ReadonlySet<string>,
): FlatRow[] {
  const rows: FlatRow[] = [];
  const visit = (
    node: TimelineNode,
    depth: number,
    parentId: string | null,
  ) => {
    const kids = node.children ?? [];
    const hasChildren = kids.length > 0;
    const isCollapsed = hasChildren && collapsed.has(node.id);
    rows.push({ node, depth, parentId, hasChildren, isCollapsed });
    if (hasChildren && !isCollapsed) {
      for (const child of kids) {
        visit(child, depth + 1, node.id);
      }
    }
  };
  visit(root, 0, null);
  return rows;
}

function computeAxisSpanMs(
  root: TimelineNode,
  playheadMs: number | null,
): number {
  let maxEnd = Math.max(1, root.endMs);
  const walk = (node: TimelineNode) => {
    if (node.endMs > maxEnd) maxEnd = node.endMs;
    if (node.startMs > maxEnd) maxEnd = node.startMs;
    for (const child of node.children ?? []) walk(child);
  };
  walk(root);
  if (playheadMs !== null && playheadMs > maxEnd) {
    maxEnd = playheadMs;
  }
  return maxEnd;
}

function formatTickMs(ms: number): string {
  if (ms <= 0) return '0ms';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) {
    const seconds = ms / 1000;
    return `${seconds >= 10 ? seconds.toFixed(0) : seconds.toFixed(1)}s`;
  }
  const minutes = Math.floor(ms / 60_000);
  const remSeconds = Math.round((ms % 60_000) / 1000);
  return remSeconds === 0 ? `${minutes}m` : `${minutes}m ${remSeconds}s`;
}

function barToneClass(
  role: TimelineNodeRole,
  status: TimelineNodeStatus,
): string {
  if (status === 'failed') return 'bg-destructive/80';
  if (role === 'journey') return 'bg-foreground/75';
  if (role === 'surface') return 'bg-primary/65';
  return 'bg-primary';
}

const TICK_FRACTIONS = [0, 0.25, 0.5, 0.75, 1] as const;

export function SpanTimeline({
  root,
  title,
  columnHeading,
  leadingIcon,
  selectedId = null,
  playheadMs = null,
  footer,
  className,
  onSelect,
  onCollapsedChange,
}: SpanTimelineProps) {
  const [collapsedSet, setCollapsedSet] = useState<Set<string>>(
    () => new Set(),
  );
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const rows = useMemo(
    () => flattenVisibleRows(root, collapsedSet),
    [root, collapsedSet],
  );

  const axisSpanMs = useMemo(
    () => computeAxisSpanMs(root, playheadMs ?? null),
    [root, playheadMs],
  );

  const toggleCollapse = useCallback(
    (id: string, nextCollapsed?: boolean) => {
      setCollapsedSet((prev) => {
        const currentlyCollapsed = prev.has(id);
        const shouldCollapse =
          nextCollapsed === undefined ? !currentlyCollapsed : nextCollapsed;
        if (shouldCollapse === currentlyCollapsed) return prev;
        const next = new Set(prev);
        if (shouldCollapse) next.add(id);
        else next.delete(id);
        onCollapsedChange?.([...next]);
        return next;
      });
    },
    [onCollapsedChange],
  );

  const focusRow = useCallback((id: string) => {
    rowRefs.current.get(id)?.focus();
  }, []);

  const handleRowKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>, row: FlatRow, index: number) => {
      if (event.key === 'ArrowDown') {
        const next = rows[index + 1];
        if (next) {
          event.preventDefault();
          focusRow(next.node.id);
        }
        return;
      }
      if (event.key === 'ArrowUp') {
        const prev = rows[index - 1];
        if (prev) {
          event.preventDefault();
          focusRow(prev.node.id);
        }
        return;
      }
      if (event.key === 'Home') {
        const first = rows[0];
        if (first) {
          event.preventDefault();
          focusRow(first.node.id);
        }
        return;
      }
      if (event.key === 'End') {
        const last = rows[rows.length - 1];
        if (last) {
          event.preventDefault();
          focusRow(last.node.id);
        }
        return;
      }
      if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (row.hasChildren && !row.isCollapsed) {
          toggleCollapse(row.node.id, true);
        } else if (row.parentId !== null) {
          focusRow(row.parentId);
        }
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        if (row.hasChildren && row.isCollapsed) {
          toggleCollapse(row.node.id, false);
        } else if (row.hasChildren) {
          const firstChild = rows[index + 1];
          if (firstChild && firstChild.parentId === row.node.id) {
            focusRow(firstChild.node.id);
          }
        }
        return;
      }
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onSelect?.(row.node.id);
      }
    },
    [focusRow, onSelect, rows, toggleCollapse],
  );

  const playheadPct =
    playheadMs !== null
      ? Math.max(0, Math.min(100, (playheadMs / axisSpanMs) * 100))
      : null;

  return (
    <section
      aria-label={title}
      className={cn(
        'overflow-hidden rounded-lg border border-border bg-card text-card-foreground',
        className,
      )}
    >
      <header className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          {leadingIcon ? (
            <span className="text-muted-foreground">{leadingIcon}</span>
          ) : null}
          <h2 className="truncate text-sm font-medium text-foreground">
            {title}
          </h2>
        </div>
        <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
          {formatTickMs(root.endMs)}
        </span>
      </header>

      <div className="grid grid-cols-[minmax(12rem,42%)_1fr] items-center border-b border-border bg-muted/30 px-3.5 py-1.5 text-[11px] font-medium text-muted-foreground">
        <span className="truncate">{columnHeading}</span>
        <div className="relative flex items-center justify-between font-mono tabular-nums">
          {TICK_FRACTIONS.map((fraction) => (
            <span key={fraction}>{formatTickMs(axisSpanMs * fraction)}</span>
          ))}
        </div>
      </div>

      <div
        role="tree"
        aria-label={title}
        className="relative divide-y divide-border/60"
      >
        {rows.map((row, index) => {
          const { node, depth, hasChildren, isCollapsed } = row;
          const isSelected = selectedId === node.id;
          const durationMs = Math.max(0, node.endMs - node.startMs);
          const leftPct = Math.max(
            0,
            Math.min(100, (node.startMs / axisSpanMs) * 100),
          );
          const rawWidthPct = (durationMs / axisSpanMs) * 100;
          const widthPct = Math.max(0.75, Math.min(100 - leftPct, rawWidthPct));

          return (
            <div
              key={node.id}
              ref={(el) => {
                if (el) rowRefs.current.set(node.id, el);
                else rowRefs.current.delete(node.id);
              }}
              role="treeitem"
              tabIndex={
                isSelected || (selectedId === null && index === 0) ? 0 : -1
              }
              aria-level={depth + 1}
              aria-selected={isSelected}
              aria-expanded={hasChildren ? !isCollapsed : undefined}
              aria-label={[node.name, node.detail, formatTickMs(durationMs)]
                .filter((part): part is string => Boolean(part))
                .join(', ')}
              data-span={node.id}
              onClick={() => onSelect?.(node.id)}
              onKeyDown={(event) => handleRowKeyDown(event, row, index)}
              className={cn(
                'grid cursor-pointer grid-cols-[minmax(12rem,42%)_1fr] items-center gap-3 px-3.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
                isSelected ? 'bg-accent/60' : 'hover:bg-muted/40',
                node.dimmed ? 'opacity-45' : undefined,
              )}
            >
              <div
                className="flex min-w-0 items-start gap-1.5"
                style={{ paddingLeft: `${depth * 14}px` }}
              >
                {hasChildren ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={
                      isCollapsed
                        ? `Expand ${node.name}`
                        : `Collapse ${node.name}`
                    }
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleCollapse(node.id);
                    }}
                    className="mt-0.5 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    <ChevronRight
                      aria-hidden="true"
                      className={cn(
                        'size-3.5 transition-transform',
                        !isCollapsed ? 'rotate-90' : undefined,
                      )}
                    />
                  </button>
                ) : (
                  <span aria-hidden="true" className="w-4 shrink-0" />
                )}

                {node.icon ? (
                  <span className="mt-0.5 shrink-0 text-muted-foreground">
                    {node.icon}
                  </span>
                ) : null}

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-xs font-medium text-foreground">
                      {node.name}
                    </span>
                    {node.status === 'failed' ? (
                      <TriangleAlert
                        aria-label="Failed"
                        className="size-3 shrink-0 text-destructive"
                      />
                    ) : null}
                  </div>
                  {node.detail ? (
                    <p className="truncate text-[11px] text-muted-foreground">
                      {node.detail}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className="relative flex h-6 items-center">
                <div className="relative h-2 w-full rounded-full bg-muted/50">
                  <div
                    className={cn(
                      'absolute top-0 h-full rounded-full',
                      barToneClass(node.role, node.status),
                    )}
                    style={{
                      left: `${leftPct}%`,
                      width: `${widthPct}%`,
                    }}
                    title={`${node.name} (${formatTickMs(durationMs)})`}
                  />
                  {playheadPct !== null ? (
                    <div
                      aria-hidden="true"
                      data-playhead="true"
                      className="pointer-events-none absolute -top-2 -bottom-2 w-px bg-primary"
                      style={{ left: `${playheadPct}%` }}
                    />
                  ) : null}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {footer ? (
        <footer className="border-t border-border px-3.5 py-2">{footer}</footer>
      ) : null}
    </section>
  );
}
