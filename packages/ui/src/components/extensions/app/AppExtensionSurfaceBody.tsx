import * as React from 'react';

import { cn } from '@/lib/utils';
import { findExtensionItem } from '@/lib/pi/extension-blocks';
import { useAppExtensionsStore } from '@/plugins/app/store';
import type { AppExtensionSurface } from '@/plugins/app/types';
import { ExtensionBlocks } from '@/components/extensions/ExtensionBlocks';
import { ItemDetailHeader } from '@/components/extensions/ExtensionItems';
import { PanelBackBar } from '@/components/extensions/PanelBackBar';
import { AppExtensionFrame } from './AppExtensionFrame';

interface AppExtensionSurfaceBodyProps {
  surface: AppExtensionSurface;
  layout: 'inline' | 'fill';
  className?: string;
}

const SurfaceUnavailableBody: React.FC<{ className?: string }> = ({ className }) => (
  <div role="status" className={cn('flex h-full min-h-32 items-center justify-center p-6 text-center', className)}>
    <p className="typography-meta text-muted-foreground">{'Nothing to show yet.'}</p>
  </div>
);

/**
 * Draws one app extension panel body: declarative blocks through the shared
 * extension block renderer (with command actions sent to the global command
 * route), or HTML through the sandboxed frame. Both support list-then-detail
 * for item blocks and `pichamber.open`.
 */
export const AppExtensionSurfaceBody: React.FC<AppExtensionSurfaceBodyProps> = ({
  surface,
  layout,
  className,
}) => {
  const [selectedItemId, setSelectedItemId] = React.useState<string | null>(null);
  const runCommand = React.useCallback(
    (command: string, args?: string) => useAppExtensionsStore.getState().runCommand(surface.extensionId, command, args),
    [surface.extensionId],
  );

  // A row that went away (or never existed) returns to the list.
  const selectedItem = surface.body && 'blocks' in surface.body && selectedItemId
    ? findExtensionItem(surface.body.blocks, selectedItemId)
    : null;
  const activeItemId = selectedItem ? selectedItemId : null;

  if ('html' in surface.body) {
    return (
      <div
        className={cn('flex min-h-0 flex-1 flex-col', layout === 'inline' && 'min-h-32', className)}
        data-app-surface-body="html"
        data-app-surface={surface.id}
      >
        {activeItemId ? (
          <PanelBackBar label="Back" onBack={() => setSelectedItemId(null)} />
        ) : null}
        <AppExtensionFrame
          title={surface.title}
          extensionId={surface.extensionId}
          html={surface.body.html}
          data={surface.body.data}
          item={activeItemId}
          layout={layout}
          onOpenPanel={(panel, item) => {
            if (panel === surface.id) setSelectedItemId(item ?? null);
          }}
        />
      </div>
    );
  }

  const blocks = surface.body.blocks;
  const messageId = `app-surface:${surface.extensionId}:${surface.id}`;
  if (blocks.length === 0) {
    return <SurfaceUnavailableBody className={className} />;
  }

  if (selectedItem) {
    return (
      <div
        className={cn(
          'flex min-h-0 flex-col',
          layout === 'fill' ? 'h-full overflow-y-auto' : 'min-w-0',
          className,
        )}
        data-app-surface-body="blocks"
        data-app-surface={surface.id}
      >
        <PanelBackBar label="Back" onBack={() => setSelectedItemId(null)} />
        <div className={cn('flex flex-col gap-5', layout === 'fill' && 'p-4')}>
          <div className="flex min-w-0 flex-col gap-2">
            <ItemDetailHeader item={selectedItem} />
            {selectedItem.description ? (
              <p className="text-pretty break-words typography-meta text-foreground">{selectedItem.description}</p>
            ) : null}
            {selectedItem.step ? (
              <p className="truncate font-mono typography-micro text-subtle-foreground">{selectedItem.step}</p>
            ) : null}
          </div>
          {selectedItem.detail?.length ? (
            <ExtensionBlocks
              blocks={selectedItem.detail}
              messageId={`${messageId}:${selectedItem.id}`}
              runCommand={runCommand}
            />
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        'min-w-0',
        layout === 'fill' ? 'h-full overflow-y-auto p-4' : '',
        className,
      )}
      data-app-surface-body="blocks"
      data-app-surface={surface.id}
    >
      <ExtensionBlocks
        blocks={blocks}
        messageId={messageId}
        runCommand={runCommand}
        onOpenItem={(item) => setSelectedItemId(item.id)}
        canOpenItem={(item) => Boolean(item.detail?.length)}
      />
    </div>
  );
};
