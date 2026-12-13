import { cn } from '@agentrail/ui/lib/utils';
import { foundationCopy } from '../../copy/foundation';

export function BrandLogo({
  className,
  decorative = false,
}: {
  className?: string;
  decorative?: boolean;
}) {
  const markClassName = cn('h-8 w-auto shrink-0', className);
  const alt = decorative ? '' : foundationCopy.app.name;
  return (
    <>
      <img
        src="/logo/full-logo-dark.svg"
        alt={alt}
        width={358}
        height={57}
        className={cn(markClassName, 'theme-to-dark')}
      />
      <img
        src="/logo/full-logo-light.svg"
        alt={alt}
        width={358}
        height={57}
        className={cn(markClassName, 'theme-to-light')}
      />
    </>
  );
}

export function accountInitial(email: string) {
  return email.trim().charAt(0).toUpperCase() || '?';
}

export const sidebarControlClassName =
  'h-9 min-h-9 justify-start gap-2 rounded-md px-2 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground group-data-[collapsed=true]/shell:size-9 group-data-[collapsed=true]/shell:flex-none group-data-[collapsed=true]/shell:justify-center group-data-[collapsed=true]/shell:px-0';

export const sidebarControlBlockClassName = `${sidebarControlClassName} w-full`;
