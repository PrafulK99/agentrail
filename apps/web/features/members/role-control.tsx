'use client';
import { ChevronDown } from 'lucide-react';
import type { OrganizationRole } from '@agentrail/contracts';
import { cn } from '@agentrail/ui/lib/utils';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from '@agentrail/ui/components/dropdown-menu';
import { memberCopy as copy } from './copy';
export function RoleControl({
  className,
  id,
  value,
  onChange,
  disabled,
  onBlur,
  ref,
  'aria-invalid': invalid,
  'aria-describedby': describedBy,
}: {
  className?: string;
  'aria-invalid'?: boolean;
  'aria-describedby'?: string;
  id: string;
  value: OrganizationRole;
  onChange: (value: OrganizationRole) => void;
  disabled: boolean;
  onBlur: () => void;
  ref?: React.Ref<HTMLButtonElement>;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={ref}
          aria-invalid={invalid}
          aria-describedby={describedBy}
          id={id}
          type="button"
          variant="secondary"
          size="compact"
          disabled={disabled}
          onBlur={onBlur}
          className={cn(
            'h-[30px] w-[87px] justify-between px-2.5 text-[13px] font-normal',
            className,
          )}
        >
          {copy[value]}
          <ChevronDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-[232px]" sideOffset={4}>
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={(role) => {
            if (role === 'admin' || role === 'member') onChange(role);
          }}
        >
          <DropdownMenuRadioItem
            value="member"
            className="h-[66px] items-start px-2.5 py-2"
          >
            <span className="flex flex-col gap-0.5">
              <span className="text-[13px] font-medium">{copy.member}</span>
              <span className="max-w-[172px] text-xs leading-4 text-muted-foreground">
                {copy.memberDescription}
              </span>
            </span>
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem
            value="admin"
            className="h-[66px] items-start px-2.5 py-2"
          >
            <span className="flex flex-col gap-0.5">
              <span className="text-[13px] font-medium">{copy.admin}</span>
              <span className="max-w-[172px] text-xs leading-4 text-muted-foreground">
                {copy.adminDescription}
              </span>
            </span>
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
