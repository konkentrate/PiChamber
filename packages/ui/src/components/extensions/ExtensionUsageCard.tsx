import React from 'react';

import { useProviderLogo } from '@/hooks/useProviderLogo';
import type { ExtensionUsageCard as ExtensionUsageCardData } from '@/lib/pi/extension-blocks';

const ProviderMark: React.FC<{ provider?: string; title: string }> = ({ provider, title }) => {
    const { src, hasLogo, onError } = useProviderLogo(provider ?? null);
    return (
        <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/60 bg-background">
            {hasLogo && src ? (
                <img src={src} alt="" draggable={false} onError={onError} className="size-5 object-contain dark:invert" />
            ) : provider ? (
                <span className="typography-micro font-medium uppercase text-muted-foreground">{provider.charAt(0)}</span>
            ) : (
                <span className="typography-micro font-medium text-muted-foreground">{title.charAt(0)}</span>
            )}
        </span>
    );
};

/** A native provider plan card shared with standalone app blocks. */
export const ExtensionUsageCard: React.FC<{ card: ExtensionUsageCardData }> = ({ card }) => (
    <section aria-label={card.title} className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/60 bg-[var(--surface-elevated)] p-3">
        <header className="flex min-w-0 items-center gap-2.5">
            <ProviderMark provider={card.provider} title={card.title} />
            <div className="min-w-0 flex-1">
                <h3 className="truncate typography-ui-label font-medium text-foreground">{card.title}</h3>
                {card.description ? <p className="truncate typography-micro text-muted-foreground">{card.description}</p> : null}
            </div>
        </header>
        {card.message ? <p className="text-pretty typography-meta text-muted-foreground">{card.message}</p> : null}
        {card.windows.map((window, index) => {
            const percent = Math.round(window.percent);
            return (
                <div key={`${index}:${window.label}`} className="flex min-w-0 flex-col gap-1.5">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                        <span className="truncate typography-meta text-foreground">{window.label}</span>
                        <span className="shrink-0 typography-meta font-medium tabular-nums text-foreground">{percent}%</span>
                    </div>
                    <div
                        role="progressbar"
                        aria-label={`${card.title} ${window.label}`}
                        aria-valuenow={percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        className="h-1.5 w-full overflow-hidden rounded-full bg-interactive-hover"
                    >
                        <div
                            className="h-full w-full origin-left rounded-full bg-primary transition-transform duration-300 motion-reduce:transition-none"
                            style={{ transform: `scaleX(${percent / 100})` }}
                        />
                    </div>
                    {window.resets || window.estimate ? (
                        <div className="flex min-w-0 flex-wrap justify-between gap-x-2 gap-y-0.5 typography-micro tabular-nums text-muted-foreground">
                            {window.resets ? <span className="truncate">Resets in {window.resets}</span> : null}
                            {window.estimate ? <span className="truncate">Estimated pace · {window.estimate}</span> : null}
                        </div>
                    ) : null}
                </div>
            );
        })}
        {card.details.length > 0 ? (
            <dl className="grid grid-cols-[minmax(5rem,auto)_1fr] gap-x-3 gap-y-1.5 border-t border-border/60 pt-2.5 typography-meta">
                {card.details.map((detail, index) => (
                    <React.Fragment key={`${index}:${detail.label}`}>
                        <dt className="truncate text-muted-foreground">{detail.label}</dt>
                        <dd className="break-words text-right font-medium tabular-nums text-foreground">{detail.value}</dd>
                    </React.Fragment>
                ))}
            </dl>
        ) : null}
    </section>
);
