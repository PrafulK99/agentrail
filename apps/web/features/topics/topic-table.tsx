'use client';

import Link from 'next/link';
import { MoreVertical, Pencil, Trash2 } from 'lucide-react';
import type { Topic } from '@agentrail/contracts';
import { Button } from '@agentrail/ui/components/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@agentrail/ui/components/dropdown-menu';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@agentrail/ui/components/table';
import { routes } from '../../lib/routes';
import { topicCopy as copy } from './copy';

export function TopicTable({
  topics,
  admin,
  onEdit,
  onRemove,
}: {
  topics: readonly Topic[];
  admin: boolean;
  onEdit: (topic: Topic) => void;
  onRemove: (topic: Topic) => void;
}) {
  return (
    <Table className="text-[13px] [&_th]:h-9 [&_th]:px-3 [&_th]:text-xs [&_td]:px-3 [&_td]:align-top">
      <TableHeader>
        <TableRow>
          <TableHead className="w-1/3">{copy.columns.topic}</TableHead>
          <TableHead>{copy.descriptionField}</TableHead>
          {admin ? (
            <TableHead className="w-12">
              <span className="sr-only">{copy.actions(copy.title)}</span>
            </TableHead>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {topics.map((topic) => (
          <TableRow key={topic.id}>
            <TableCell className="whitespace-normal">
              <Link
                data-tour="choices"
                href={routes.topicAnalytics(topic.id)}
                className="font-semibold hover:underline"
                aria-label={copy.analyticsFor(topic.name)}
              >
                {topic.name}
              </Link>
            </TableCell>
            <TableCell className="leading-5 whitespace-normal text-muted-foreground">
              {topic.description}
            </TableCell>
            {admin ? (
              <TableCell className="py-1">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      id={`topic-actions-${topic.id}`}
                      size="kebab"
                      variant="ghost"
                      aria-label={copy.actions(topic.name)}
                    >
                      <MoreVertical aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" width="actions">
                    <DropdownMenuItem onSelect={() => onEdit(topic)}>
                      <Pencil aria-hidden="true" />
                      {copy.edit}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => onRemove(topic)}
                    >
                      <Trash2 aria-hidden="true" />
                      {copy.remove}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </TableCell>
            ) : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
