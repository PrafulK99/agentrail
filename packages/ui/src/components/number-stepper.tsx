'use client';

/*
 * Adapted from affectUI's free Number Input component (https://www.affectui.com).
 * Copyright (c) 2026 Florian Höller (adfects), MIT License (see NOTICE and LICENSES/MIT.txt).
 */

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
} from 'react';

import { cn } from '../lib/utils';

/*
 * Number stepper, pulled from AffectUI's free Number Input
 * (MIT; see NOTICE) and laid out as − value +. The − and + buttons repeat while held, the arrow
 * keys step, Page Up / Page Down take ten steps and Home / End go to the
 * limits. Typing commits on blur or Enter and is kept between min and max.
 * The styles read the --ui-* bridge in globals.css, so the frame has the
 * Input look (border, focus border and 3px ring) in both themes. The icons are
 * AffectUI's own. Label and hint come from Field: give the stepper the id the
 * FieldLabel points at, and aria-describedby for the hint.
 */

const numberStepperCopy = {
  decrease: 'Decrease',
  increase: 'Increase',
} as const;

type NumberStepperProps = Omit<
  ComponentPropsWithRef<'input'>,
  | 'type'
  | 'size'
  | 'value'
  | 'defaultValue'
  | 'onChange'
  | 'min'
  | 'max'
  | 'step'
  | 'role'
> & {
  value: number;
  onValueChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** sm 32 · md 40 · lg 48 high */
  size?: 'sm' | 'md' | 'lg';
  decreaseLabel?: string;
  increaseLabel?: string;
};

function NumberStepper({
  value,
  onValueChange,
  min = -Infinity,
  max = Infinity,
  step = 1,
  size = 'md',
  decreaseLabel = numberStepperCopy.decrease,
  increaseLabel = numberStepperCopy.increase,
  className,
  id,
  disabled,
  readOnly,
  onKeyDown,
  onBlur,
  ...rest
}: NumberStepperProps) {
  const input = useRef<HTMLInputElement | null>(null);
  // What is typed while the field is being edited; null shows the value.
  const [draft, setDraft] = useState<string | null>(null);
  const invalid =
    rest['aria-invalid'] === true || rest['aria-invalid'] === 'true';
  const bigStep = step * 10;

  const clamp = (next: number) => Math.min(max, Math.max(min, next));
  const set = (next: number) => {
    if (next !== value) onValueChange(next);
  };

  const commit = () => {
    if (draft === null) return;
    const parsed = read(draft);
    setDraft(null);
    if (parsed === null) return;
    set(clamp(round(parsed, step)));
  };

  // One step up or down from the value (or what is typed), onto the step grid.
  const nudge = (direction: 1 | -1, by = step) => {
    if (disabled || readOnly) return;
    const typed = draft === null ? value : read(draft);
    const base = typed ?? value;
    const origin = Number.isFinite(min) ? min : 0;
    let next: number;
    if (by !== step) {
      next = clamp(
        round(
          origin + Math.round((base + direction * by - origin) / step) * step,
          step,
        ),
      );
    } else {
      const k = (base - origin) / by;
      // Off the grid: the first step lands on it instead of jumping past.
      const snapped =
        direction > 0 ? Math.floor(k + 1e-9) + 1 : Math.ceil(k - 1e-9) - 1;
      next = clamp(round(origin + snapped * by, by));
    }
    setDraft(null);
    if (next === base) {
      if (draft !== null) set(next);
      return;
    }
    set(next);
    roll(input.current, direction);
  };

  const atMin = value <= min;
  const atMax = value >= max;

  // Hold − or + to keep stepping: a pause, then faster.
  const hold = useRef<{ timer: number; direction: 1 | -1 } | null>(null);
  const nudgeRef = useRef(nudge);
  useLayoutEffect(() => {
    nudgeRef.current = nudge;
  });
  const stop = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
    hold.current = null;
  };
  const press = (direction: 1 | -1) => {
    stop();
    nudgeRef.current(direction);
    const tick = (delay: number) => {
      hold.current = {
        direction,
        timer: window.setTimeout(() => {
          nudgeRef.current(direction);
          tick(delay >= 400 ? 120 : Math.max(40, delay * 0.9));
        }, delay),
      };
    };
    tick(400);
  };
  useEffect(() => {
    const held = hold;
    return () => {
      if (held.current) window.clearTimeout(held.current.timer);
    };
  }, []);
  // A held button stops at the limit instead of firing at nothing.
  useEffect(() => {
    const held = hold.current;
    if (!held) return;
    if ((held.direction > 0 && atMax) || (held.direction < 0 && atMin)) {
      window.clearTimeout(held.timer);
      hold.current = null;
    }
  }, [atMax, atMin]);

  const stepper = (direction: 1 | -1) => {
    const blocked =
      disabled || readOnly || (direction > 0 ? atMax : atMin) || false;
    return (
      <button
        type="button"
        className="ui-nst__step"
        // One tab stop per field, as in the spinbutton pattern: the arrow keys
        // step, the buttons are for the pointer.
        tabIndex={-1}
        aria-label={direction > 0 ? increaseLabel : decreaseLabel}
        aria-controls={id}
        aria-disabled={blocked || undefined}
        disabled={disabled}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          // Keeps the caret in the field and starts the hold-to-repeat.
          event.preventDefault();
          if (!blocked) press(direction);
        }}
        onPointerUp={stop}
        onPointerLeave={stop}
        onPointerCancel={stop}
        onContextMenu={(event) => event.preventDefault()}
        onClick={(event) => {
          // Enter or Space on a focused button; pointer clicks start above.
          if (event.detail === 0 && !blocked) nudge(direction);
        }}
      >
        {direction > 0 ? <PlusIcon /> : <MinusIcon />}
      </button>
    );
  };

  return (
    <div
      data-slot="number-stepper"
      data-size={size}
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
      className={cn('ui-nst', className)}
    >
      <style href="ui-number-stepper" precedence="default">
        {css}
      </style>
      {stepper(-1)}
      <input
        {...rest}
        ref={(element) => {
          input.current = element;
          const { ref } = rest;
          if (typeof ref === 'function') ref(element);
          else if (ref) ref.current = element;
        }}
        id={id}
        className="ui-nst__input"
        type="text"
        role="spinbutton"
        inputMode={
          min < 0 ? 'text' : Number.isInteger(step) ? 'numeric' : 'decimal'
        }
        autoComplete="off"
        spellCheck={false}
        value={draft ?? String(value)}
        disabled={disabled}
        readOnly={readOnly}
        aria-valuenow={value}
        aria-valuemin={Number.isFinite(min) ? min : undefined}
        aria-valuemax={Number.isFinite(max) ? max : undefined}
        aria-invalid={invalid || undefined}
        onChange={(event) => setDraft(event.target.value.replace(TYPED, ''))}
        onBlur={(event) => {
          commit();
          onBlur?.(event);
        }}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (event.defaultPrevented || event.nativeEvent.isComposing) return;
          if (readOnly) return;
          const keys: Record<string, () => void> = {
            ArrowUp: () => nudge(1),
            ArrowDown: () => nudge(-1),
            PageUp: () => nudge(1, bigStep),
            PageDown: () => nudge(-1, bigStep),
            Enter: commit,
            Escape: () => setDraft(null),
          };
          if (Number.isFinite(min)) {
            keys.Home = () => {
              setDraft(null);
              set(min);
            };
          }
          if (Number.isFinite(max)) {
            keys.End = () => {
              setDraft(null);
              set(max);
            };
          }
          const run = keys[event.key];
          if (!run) return;
          // Enter still submits the form; Escape counts only while typing.
          if (event.key === 'Escape' && draft === null) return;
          if (event.key !== 'Enter') event.preventDefault();
          run();
        }}
      />
      {stepper(1)}
    </div>
  );
}

/** What can be typed: digits, a decimal point and a minus. */
const TYPED = /[^\d.\-−]/g;

/** What is typed as a number; null when empty or not a number. */
function read(text: string) {
  const normalised = text.trim().replace('−', '-');
  if (normalised === '') return null;
  const parsed = Number(normalised);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Rounds away float noise (0.1 + 0.2) to the step's own decimals, at least 10. */
function round(value: number, step: number) {
  const places = Math.max(10, (String(step).split('.')[1] ?? '').length);
  return Number(value.toFixed(Math.min(places, 15)));
}

/**
 * The one motion: the new value rolls in from the direction it moved. It is
 * skipped where the page cannot animate (jsdom has no Web Animations and no
 * stylesheet tokens), and under reduced motion.
 */
function roll(element: HTMLInputElement | null, direction: 1 | -1) {
  if (!element || typeof element.animate !== 'function') return;
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    return;
  }
  const duration = Number.parseFloat(
    getComputedStyle(element).getPropertyValue('--motion-disclosure'),
  );
  if (!Number.isFinite(duration) || duration <= 0) return;
  element.animate(
    [
      { transform: `translateY(${String(direction * 5)}px)`, opacity: 0.35 },
      { transform: 'none', opacity: 1 },
    ],
    { duration, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
  );
}

/* Icons: AffectUI's own (Hugeicons Free, MIT), drawn at 16px. */
function MinusIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M20 12H4" />
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M12 4v16M20 12H4" />
    </svg>
  );
}

const css = /* css */ `
.ui-nst {
  --h: 40px;
  --step: 38px;
  --fs: 14px;
  --value: 40px;

  display: inline-flex;
  align-items: center;
  box-sizing: border-box;
  height: var(--h);
  border: 1px solid var(--ui-control-border);
  border-radius: var(--ui-radius);
  background: var(--ui-canvas);
  color: var(--ui-ink);
  font-family: var(--ui-font);
  transition:
    border-color var(--motion-menu-in) ease,
    box-shadow var(--motion-menu-in) ease;
}
.ui-nst[data-size='sm'] { --h: 32px; --step: 30px; --fs: 13px; --value: 34px; }
.ui-nst[data-size='lg'] { --h: 48px; --step: 46px; --fs: 15px; --value: 50px; }
.ui-nst:focus-within {
  border-color: var(--ui-control-border-focus);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ui-focus) 12%, transparent);
}
.ui-nst[data-invalid],
.ui-nst[data-invalid]:focus-within {
  border-color: var(--ui-control-border-danger);
}
.ui-nst[data-invalid]:focus-within {
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--ui-control-border-danger) 12%, transparent);
}
.ui-nst[data-disabled] {
  border-color: var(--ui-control-border-muted);
  background: var(--ui-disabled);
  opacity: 0.7;
}

.ui-nst__input {
  width: var(--value);
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  outline: 0;
  background: transparent;
  color: inherit;
  text-align: center;
  font-family: var(--ui-font-numeric);
  font-size: var(--fs);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  appearance: none;
}
.ui-nst__input:disabled { color: var(--ui-muted); }

.ui-nst__step {
  display: grid;
  flex: none;
  place-items: center;
  width: var(--step);
  height: var(--step);
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: var(--ui-radius-sm);
  background: transparent;
  color: var(--ui-icon);
  touch-action: manipulation;
  user-select: none;
  -webkit-tap-highlight-color: transparent;
  transition:
    background-color var(--motion-menu-in) ease,
    color var(--motion-menu-in) ease;
}
.ui-nst__step:hover:not([aria-disabled]):not(:disabled) {
  background: var(--ui-highlight);
  color: var(--ui-ink);
}
.ui-nst__step[aria-disabled],
.ui-nst__step:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}
.ui-nst__step svg { display: block; }

@media (prefers-reduced-motion: reduce) {
  .ui-nst,
  .ui-nst__step { transition: none; }
}
`;

export { NumberStepper };
