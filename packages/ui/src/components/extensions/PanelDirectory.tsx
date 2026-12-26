import React from 'react';
import { cn } from '@/lib/utils';

/** Shared chrome for the session and standalone panels listed under Extensions. */
export function PanelDirectorySection({ title, count, children }: {
  title: string;
  count: number;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="border-t border-border/60 first:border-t-0">
      <p className="flex items-center gap-1.5 px-3 pb-0.5 pt-1.5 typography-micro font-medium text-muted-foreground">
        {title}
        <span className="tabular-nums text-subtle-foreground">{count}</span>
      </p>
      <div className="flex flex-col p-1 pt-0.5">{children}</div>
    </section>
  );
}

export function PanelDirectoryRow({ testId, content, description, onOpen, action, onAction }: {
  testId: string;
  content: React.ReactNode;
  description?: string;
  onOpen?: () => void;
  action: string;
  onAction: () => void;
}) {
  const rowClass = 'flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1 text-left';
  return (
    <div className="group flex min-w-0 items-center gap-1 rounded-md hover:bg-interactive-hover" data-testid={testId}>
      {onOpen ? (
        <button type="button" onClick={onOpen}
          className={cn(rowClass, 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--interactive-focus-ring)]')}>
          {content}
        </button>
      ) : <div className={rowClass} title={description}>{content}</div>}
      <button type="button" onClick={onAction}
        className="shrink-0 rounded-md px-2 py-1 typography-micro text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--interactive-focus-ring)]">
        {action}
      </button>
    </div>
  );
}
