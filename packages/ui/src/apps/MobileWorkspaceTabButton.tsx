import React from 'react';
import { motion } from 'motion/react';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import { cn } from '@/lib/utils';

export const MOBILE_WORKSPACE_TAB_STRIP_CLASS = 'flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto overflow-y-hidden py-1 scrollbar-none';

export function MobileWorkspaceTabButton({ label, icon, active, onSelect, compact, selectionLayoutId, reducedMotion }: {
  label: string;
  icon: IconName;
  active: boolean;
  onSelect: () => void;
  compact?: boolean;
  selectionLayoutId?: string;
  reducedMotion?: boolean;
}) {
  const transition = reducedMotion ? { duration: 0 } : { type: 'spring' as const, stiffness: 520, damping: 40, mass: 0.8 };
  return (
    <motion.button
      layout={selectionLayoutId ? 'position' : undefined}
      transition={transition}
      type="button"
      role="tab"
      aria-selected={active}
      aria-label={label}
      onClick={onSelect}
      className={cn(
        'relative flex min-h-11 items-center justify-center gap-1 rounded-lg py-2 typography-ui-label transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
        active && !compact ? 'min-w-0 shrink px-2.5 text-foreground' : 'size-11 shrink-0',
        active ? 'text-foreground' : 'text-muted-foreground hover:bg-interactive-hover hover:text-foreground',
      )}
    >
      {active ? <motion.span layoutId={selectionLayoutId} transition={transition}
        className="absolute inset-0 rounded-lg bg-interactive-selection" aria-hidden="true" /> : null}
      <Icon name={icon} className="relative size-5 shrink-0" aria-hidden="true" />
      {active && !compact ? (
        <motion.span initial={!selectionLayoutId || reducedMotion ? false : { opacity: 0, x: -4 }}
          animate={{ opacity: 1, x: 0 }} transition={transition} className="relative truncate">
          {label}
        </motion.span>
      ) : null}
    </motion.button>
  );
}
