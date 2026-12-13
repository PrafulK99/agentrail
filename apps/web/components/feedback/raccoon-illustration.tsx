import Image from 'next/image';

// The Agentrail raccoon at its one size, 240 × 123, over its ground shadow.
// Each theme has its own drawing; the document theme picks which one shows.
export function RaccoonIllustration() {
  return (
    <span aria-hidden="true" className="relative block h-[123px] w-60 shrink-0">
      <svg
        viewBox="0 0 230 8"
        className="absolute inset-x-[2.08%] bottom-2.5 h-2"
        preserveAspectRatio="none"
      >
        <ellipse
          cx="115"
          cy="4"
          rx="115"
          ry="4"
          className="fill-[var(--illustration-shadow)]"
        />
      </svg>
      <span className="absolute inset-x-0 top-0 h-[113px] overflow-hidden">
        <Image
          src="/illustrations/raccoon-light.png"
          alt=""
          width={220}
          height={125}
          className="absolute top-2 left-0 dark:hidden"
        />
        <Image
          src="/illustrations/raccoon-dark.png"
          alt=""
          width={220}
          height={125}
          className="absolute top-2 left-0 hidden dark:block"
        />
      </span>
    </span>
  );
}
