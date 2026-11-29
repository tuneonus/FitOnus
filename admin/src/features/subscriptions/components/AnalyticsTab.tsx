'use client';

import React from 'react';
import { ChartColumn } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { GeminiAnalyticsSection, useGeminiSettings } from '@/features/settings';
import { UnavailableState } from './UnavailableState';

/**
 * Subscription analytics (gated) plus the existing AI usage and cost analytics, reused as-is from Settings so request,
 * token and cost monitoring has a single implementation. It is mounted only while this tab is open.
 */
export function AnalyticsTab() {
  const gemini = useGeminiSettings();

  return (
    <div className="space-y-6">
      <Panel
        icon={<ChartColumn />}
        title="Subscription analytics"
        description="Members per plan, active complimentary grants, renewals and revenue."
      >
        <UnavailableState
          capability="subscriptionAnalytics"
          title="Subscription analytics not available yet"
          detail="Per-member allowance usage, requests, tokens and cost are available now: open a member under Members."
        />
      </Panel>

      <section aria-labelledby="subscriptions-ai-usage-heading" className="space-y-3">
        <div>
          <h2 id="subscriptions-ai-usage-heading" className="card-title">
            AI requests, tokens and cost
          </h2>
          <p className="card-subtitle">
            Across all members, from the existing AI usage analytics (also under Settings → AI). Per-member usage and
            allowance windows are on each member&apos;s page under Members.
          </p>
        </div>
        {gemini.isLoading ? (
          <div className="card flex h-48 items-center justify-center">
            <LoadingSpinner size="lg" label="Loading AI usage…" />
          </div>
        ) : (
          <GeminiAnalyticsSection
            summary={gemini.usageSummary}
            featureBreakdown={gemini.featureBreakdown}
            modelBreakdown={gemini.modelBreakdown}
            trends={gemini.trends}
            events={gemini.events}
            eventsTotal={gemini.eventsTotal}
            eventsLimit={gemini.eventsLimit}
            eventsOffset={gemini.eventsOffset}
            eventsFeatureFilter={gemini.eventsFeatureFilter}
            isRefreshingEvents={gemini.isRefreshingEvents}
            onFilterChange={(feature) => {
              gemini.setEventsFeatureFilter(feature);
              void gemini.fetchEventsOnly(0, feature);
            }}
            onPageChange={(offset) => {
              void gemini.fetchEventsOnly(offset, gemini.eventsFeatureFilter);
            }}
          />
        )}
      </section>
    </div>
  );
}
