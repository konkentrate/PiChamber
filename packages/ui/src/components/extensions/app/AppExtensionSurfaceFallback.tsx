import * as React from 'react';

import { Button } from '@/components/ui/button';
import { WorkingMark } from '@/components/ui/WorkingMark';
import { cn } from '@/lib/utils';

interface AppExtensionSurfaceFallbackProps {
  mode: 'loading' | 'error' | 'unavailable';
  message?: string;
  onRetry?: () => void;
  onClose?: () => void;
  closeLabel?: string;
  className?: string;
}

/** Accessible loading/error/unavailable state for a surface host. */
export const AppExtensionSurfaceFallback: React.FC<AppExtensionSurfaceFallbackProps> = ({
  mode,
  message,
  onRetry,
  onClose,
  closeLabel = 'Close',
  className,
}) => {
  const text = mode === 'loading'
    ? message ?? 'Loading app extension…'
    : mode === 'error'
      ? message ?? 'Could not load app extensions.'
      : message ?? 'This surface is not available. It may have been removed or its app extension turned off.';
  return (
    <div
      role={mode === 'error' ? 'alert' : 'status'}
      className={cn('flex h-full min-h-40 flex-col items-center justify-center gap-3 p-6 text-center', className)}
    >
      {mode === 'loading' ? (
        <span className="inline-flex items-center gap-2 typography-meta text-muted-foreground">
          <WorkingMark size="sm" className="size-3.5" />
          {text}
        </span>
      ) : (
        <p className="max-w-md text-pretty typography-meta text-muted-foreground">{text}</p>
      )}
      <div className="flex flex-wrap items-center justify-center gap-2">
        {mode === 'error' && onRetry ? (
          <Button variant="outline" size="sm" onClick={onRetry}>{'Try again'}</Button>
        ) : null}
        {mode !== 'loading' && onClose ? (
          <Button variant="ghost" size="sm" onClick={onClose}>{closeLabel}</Button>
        ) : null}
      </div>
    </div>
  );
};
