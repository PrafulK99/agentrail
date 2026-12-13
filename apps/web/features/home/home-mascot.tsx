import Image from 'next/image';
import { Caveat } from 'next/font/google';
import { cn } from '@agentrail/ui/lib/utils';
import { homeCopy } from './copy';

const caveat = Caveat({
  weight: '700',
  subsets: ['latin'],
  display: 'swap',
});

// Ears sit on the home ask box. Hovering or focusing the box lifts the face
// and cycles a handwritten hint to its right.
export function HomePeek() {
  return (
    <div className="pointer-events-none absolute right-0 bottom-[calc(100%-1px)] h-[60px] w-full">
      {/* Figma's Raccoon peek: the ears at rest (29px), down to the eyes on
          hover (50px), the drawing's top edge pinned to the box's top. */}
      <div className="absolute right-[60px] bottom-0 h-[29px] w-[100px] overflow-hidden transition-[height] duration-200 ease-out group-hover/ask:h-[50px] group-focus-within/ask:h-[50px] motion-reduce:transition-none">
        <Image
          src="/brand/agentrail-mascot-peek.png"
          alt=""
          width={200}
          height={100}
          sizes="100px"
          draggable={false}
          className="absolute top-0 left-0 w-[100px] max-w-none select-none"
        />
      </div>
      <div
        className={cn(
          'absolute bottom-[22px] left-[calc(100%-52px)] grid -rotate-6 opacity-0 transition-opacity duration-200 group-hover/ask:opacity-100 group-focus-within/ask:opacity-100 motion-reduce:transition-none',
          caveat.className,
        )}
      >
        {homeCopy.hints.map((hint, index) => (
          <span
            key={hint}
            aria-hidden="true"
            className={cn(
              'col-start-1 row-start-1 text-[21px] leading-[21px] font-bold whitespace-nowrap text-foreground',
              index === 0 ? 'opacity-100' : 'opacity-0',
              'motion-safe:animate-home-raccoon-hint',
            )}
            style={{ animationDelay: `${String(index * -2.5)}s` }}
          >
            {hint}
          </span>
        ))}
      </div>
    </div>
  );
}
