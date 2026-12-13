import type { ComponentProps, ReactNode, Ref } from 'react';
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from './card';
import { cn } from '../lib/utils';

export function PagePanel({
  title,
  description,
  children,
  footer,
  leading,
  width = 'form',
  headingRef,
  className,
  ...props
}: Omit<ComponentProps<'section'>, 'title'> & {
  title: string;
  description?: string;
  footer?: ReactNode;
  leading?: ReactNode;
  width?: 'form' | 'content';
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  return (
    <section
      className={cn(
        'w-full',
        width === 'content' ? 'max-w-4xl' : 'max-w-md',
        className,
      )}
      {...props}
    >
      <Card size="panel">
        <CardHeader>
          {leading}
          <CardTitle>
            <h1 ref={headingRef} tabIndex={-1}>
              {title}
            </h1>
          </CardTitle>
          {description ? (
            <CardDescription>{description}</CardDescription>
          ) : null}
        </CardHeader>
        {children != null ? (
          <CardContent className="flex min-w-0 flex-col gap-5">
            {children}
          </CardContent>
        ) : null}
        {footer ? (
          <CardFooter className="flex flex-wrap justify-end gap-3">
            {footer}
          </CardFooter>
        ) : null}
      </Card>
    </section>
  );
}
