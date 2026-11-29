import React from 'react';
import { Lock } from 'lucide-react';
import { EmptyState } from '@/components/ui/EmptyState';
import { MONETIZATION_CAPABILITIES, type MonetizationCapability } from '../capabilities';

interface UnavailableStateProps {
  capability: MonetizationCapability;
  title: string;
  /** What will appear here once the API exists. */
  detail?: string;
  /** Inline notice for a section inside a panel, instead of the full empty state. */
  compact?: boolean;
}

/** "Not available yet" placeholder for data whose backend API does not exist. It never shows simulated data. */
export function UnavailableState({ capability, title, detail, compact = false }: UnavailableStateProps) {
  const { reason } = MONETIZATION_CAPABILITIES[capability];
  const description = detail ? `${detail} ${reason}` : reason;

  if (!compact) return <EmptyState icon={<Lock />} title={title} description={description} />;

  return (
    <div className="flex items-start gap-2.5 rounded-lg border border-dashed border-ink-700 bg-ink-900/50 px-4 py-3">
      <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-ink-500" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[13px] font-medium text-ink-100">{title}</p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-ink-400">{description}</p>
      </div>
    </div>
  );
}
