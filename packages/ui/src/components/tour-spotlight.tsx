'use client';

import * as React from 'react';
import { CheckIcon, ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';

import { cn } from '../lib/utils';
import { Button } from './button';

type TourSpotlightLabels = {
  back: string;
  next: string;
  skip: string;
};

type TourSpotlightProps = {
  /** Changes on every stop, so the title takes focus again. */
  stepKey: string;
  /** The element the step is about. */
  target: Element | null;
  side?: 'top' | 'right' | 'bottom' | 'left';
  counter: string;
  title: string;
  body: React.ReactNode;
  /** The forward action is the last stop, so its button finishes the tour. */
  final?: boolean;
  labels: TourSpotlightLabels;
  /** Absent on the first stop, which has no Back. */
  onBack: (() => void) | undefined;
  onNext: () => void;
  onSkip: () => void;
  onClose?: () => void;
};

const SPOTLIGHT_PADDING = 8;
const CARD_WIDTH = 340;
const VIEWPORT_PADDING = 16;
const CARD_OFFSET = 14;

type Box = { top: number; left: number; width: number; height: number };

function sameBox(a: Box | null, b: Box | null) {
  return (
    a === b ||
    (a !== null &&
      b !== null &&
      a.top === b.top &&
      a.left === b.left &&
      a.width === b.width &&
      a.height === b.height)
  );
}

function boxOf(element: Element): Box | null {
  const rect = element.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  return {
    top: Math.round(rect.top),
    left: Math.round(rect.left),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

export function tourScrollOptions(
  reduceMotion: boolean,
): ScrollIntoViewOptions {
  return {
    behavior: reduceMotion ? 'auto' : 'smooth',
    block: 'center',
    inline: 'center',
  };
}

function isSubmitButton(target: EventTarget | null) {
  if (target === null || typeof target !== 'object') return false;
  if (!('tagName' in target) || !('type' in target)) return false;
  const control = target as { tagName: unknown; type: unknown };
  return (
    typeof control.tagName === 'string' &&
    control.tagName.toLowerCase() === 'button' &&
    control.type === 'submit'
  );
}

type KeyInput = {
  key: string;
  shiftKey: boolean;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  target: EventTarget | null;
};

// Enter, Space and → move on. Shift+Enter and ← move back. Escape leaves.
export function tourKeyAction(
  event: KeyInput,
  canGoBack: boolean,
): 'next' | 'back' | 'dismiss' | null {
  if (event.key === 'Escape') return 'dismiss';
  if (event.altKey || event.ctrlKey || event.metaKey) return null;
  if (event.key === 'Enter' && event.shiftKey) return canGoBack ? 'back' : null;
  if (
    event.key === 'ArrowRight' ||
    event.key === ' ' ||
    event.key === 'Enter'
  ) {
    if (isSubmitButton(event.target)) return null;
    return 'next';
  }
  if (event.key === 'ArrowLeft') return canGoBack ? 'back' : null;
  return null;
}

export function tourCardSide(
  box: Box,
  side: NonNullable<TourSpotlightProps['side']>,
  viewportWidth: number,
): NonNullable<TourSpotlightProps['side']> {
  const overflows =
    box.left +
      box.width +
      SPOTLIGHT_PADDING +
      CARD_OFFSET +
      CARD_WIDTH +
      VIEWPORT_PADDING >
    viewportWidth;
  return side === 'right' && overflows ? 'bottom' : side;
}

// Bring the stop to the centre, then keep its box current while that scroll,
// a resize, or a layout change moves it. The highlight eases in CSS.
function useTargetBox(target: Element | null) {
  const [box, setBox] = React.useState<Box | null>(null);
  React.useEffect(() => {
    if (target === null) {
      setBox(null);
      return;
    }
    const reduce = window.matchMedia(
      '(prefers-reduced-motion: reduce)',
    ).matches;
    target.scrollIntoView(tourScrollOptions(reduce));
    const update = () => {
      const next = boxOf(target);
      setBox((current) => (sameBox(current, next) ? current : next));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(target);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [target]);
  return box;
}

function anchorRect(box: Box | null): DOMRect {
  if (box !== null) {
    return new DOMRect(
      box.left - SPOTLIGHT_PADDING,
      box.top - SPOTLIGHT_PADDING,
      box.width + SPOTLIGHT_PADDING * 2,
      box.height + SPOTLIGHT_PADDING * 2,
    );
  }
  return new DOMRect(window.innerWidth / 2, window.innerHeight / 2, 0, 0);
}

/**
 * One stop of a guided tour: a non-modal card beside the element it is about,
 * with the rest of the page dimmed around that element. The page scrolls
 * the element to the centre, and the highlight eases over to it. Enter,
 * Space and → move on, Shift+Enter and ← move back, and Escape skips.
 * The app owns the steps, their copy, navigation and what Skip records.
 */
function TourSpotlight({
  stepKey,
  target,
  side = 'bottom',
  counter,
  title,
  body,
  final = false,
  labels,
  onBack,
  onNext,
  onSkip,
  onClose,
}: TourSpotlightProps) {
  const titleId = React.useId();
  const bodyId = React.useId();
  const counterId = React.useId();
  const cardRef = React.useRef<HTMLDivElement>(null);
  const box = useTargetBox(target);
  const latest = React.useRef(box);
  latest.current = box;
  // Read on every frame (`updatePositionStrategy="always"`), so the card
  // follows the target as the page scrolls it into the centre.
  const anchor = React.useRef({
    getBoundingClientRect: () => anchorRect(latest.current),
  });

  React.useEffect(() => {
    cardRef.current?.focus({ preventScroll: true });
  }, [stepKey]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onSkip();
        return;
      }
      // Leave page inputs and controls usable while the non-modal tour is open.
      const card = cardRef.current;
      if (
        !card ||
        !(event.target instanceof Node) ||
        !card.contains(event.target)
      ) {
        return;
      }
      const action = tourKeyAction(event, onBack !== undefined);
      if (action === null) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === 'next') onNext();
      else if (action === 'back') onBack?.();
      else onSkip();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onBack, onNext, onSkip]);

  if (box === null) return null;
  const cardSide = tourCardSide(box, side, window.innerWidth);
  return (
    <PopoverPrimitive.Root open modal={false}>
      <PopoverPrimitive.Anchor virtualRef={anchor} />
      <PopoverPrimitive.Portal>
        <div
          aria-hidden="true"
          data-slot="tour-spotlight"
          className="pointer-events-none fixed z-[60] rounded-lg outline-2 outline-[var(--color-border-accent)] shadow-[0_0_0_9999px_var(--color-bg-overlay)] transition-[top,left,width,height] duration-[300ms] ease-out motion-reduce:transition-none"
          style={{
            top: box.top - SPOTLIGHT_PADDING,
            left: box.left - SPOTLIGHT_PADDING,
            width: box.width + SPOTLIGHT_PADDING * 2,
            height: box.height + SPOTLIGHT_PADDING * 2,
          }}
        />
      </PopoverPrimitive.Portal>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          ref={cardRef}
          tabIndex={-1}
          data-slot="tour-card"
          aria-labelledby={titleId}
          // The counter is part of the description, so "3 of 15" is read
          // with the stop whenever the card opens.
          aria-describedby={`${counterId} ${bodyId}`}
          side={cardSide}
          align="start"
          sideOffset={CARD_OFFSET}
          collisionPadding={VIEWPORT_PADDING}
          updatePositionStrategy="always"
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cardRef.current?.focus({ preventScroll: true });
          }}
          // The app moves focus when the tour ends; there is no trigger.
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onClose?.();
          }}
          onEscapeKeyDown={(event) => event.preventDefault()}
          // The card stays until Next, Back or Skip.
          onInteractOutside={(event) => event.preventDefault()}
          className={cn(
            'z-[60] flex w-[340px] flex-col gap-2 rounded-sm border border-[var(--color-border-menu)] bg-popover px-4 py-3.5 text-popover-foreground shadow-[var(--shadow-popover)] outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-open:duration-[var(--motion-menu-in)] data-open:ease-out motion-reduce:animate-none!',
          )}
        >
          <div className="flex items-center gap-2">
            <span
              id={counterId}
              className="text-xs text-[var(--color-text-tertiary)] tabular-nums"
            >
              {counter}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="compact"
              className="ml-auto -mr-2"
              onClick={onSkip}
            >
              {labels.skip}
            </Button>
          </div>
          <h2
            id={titleId}
            tabIndex={-1}
            className="text-[15px] leading-[22px] font-semibold outline-none"
          >
            {title}
          </h2>
          <div
            id={bodyId}
            className="text-[13px] leading-5 text-[var(--color-text-secondary)]"
          >
            {body}
          </div>
          <div className="mt-2 flex items-center justify-end gap-2">
            {onBack ? (
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={onBack}
              >
                <ChevronLeftIcon aria-hidden="true" />
                {labels.back}
              </Button>
            ) : null}
            <Button type="button" variant="primary" size="sm" onClick={onNext}>
              {labels.next}
              {final ? (
                <CheckIcon aria-hidden="true" />
              ) : (
                <ChevronRightIcon aria-hidden="true" />
              )}
            </Button>
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

export { TourSpotlight };
export type { TourSpotlightLabels, TourSpotlightProps };
