'use client';

import { foundationCopy } from '../../copy/foundation';

import { useTheme } from 'next-themes';

import { Moon, Sun } from 'lucide-react';

import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from '@agentrail/ui/components/tooltip';

import { Button } from '@agentrail/ui/components/button';

export function ThemeToggle() {
  const { setTheme } = useTheme();

  return (
    <div>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            className="theme-to-dark size-8 text-muted-foreground hover:bg-accent hover:text-foreground"
            variant="ghost"
            size="icon-sm"
            aria-label={foundationCopy.theme.useDark}
            title={foundationCopy.theme.useDark}
            onClick={() => setTheme('dark')}
          >
            <Moon aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent
          side="right"
          className="hidden min-[1024px]:inline-flex"
        >
          {foundationCopy.theme.useDark}
        </TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            className="theme-to-light size-8 text-muted-foreground hover:bg-accent hover:text-foreground"
            variant="ghost"
            size="icon-sm"
            aria-label={foundationCopy.theme.useLight}
            title={foundationCopy.theme.useLight}
            onClick={() => setTheme('light')}
          >
            <Sun aria-hidden="true" />
          </Button>
        </TooltipTrigger>
        <TooltipContent
          side="right"
          className="hidden min-[1024px]:inline-flex"
        >
          {foundationCopy.theme.useLight}
        </TooltipContent>
      </Tooltip>
    </div>
  );
}
