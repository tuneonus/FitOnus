export type SubscriptionsTab = 'members' | 'plans' | 'allowances' | 'requests' | 'analytics' | 'history';

export const SUBSCRIPTIONS_TABS: ReadonlyArray<{ id: SubscriptionsTab; label: string }> = [
  { id: 'members', label: 'Members' },
  { id: 'plans', label: 'Plans & pricing' },
  { id: 'allowances', label: 'AI allowances' },
  { id: 'requests', label: 'Access requests' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'history', label: 'History' },
];

/**
 * The approved AI allowance rules (Monetization decisions), shown to administrators as reference text. They are
 * policy, not server data: limits, weights and usage load from the backend once its APIs are released.
 */
export const ALLOWANCE_RULES: ReadonlyArray<{ label: string; detail: string }> = [
  { label: 'Unit', detail: 'Weighted AI units: each AI feature costs a configurable number of units per request.' },
  {
    label: 'Windows',
    detail: 'A plan can have a weekly and a monthly allowance at the same time; each request counts against both.',
  },
  { label: 'Weekly reset', detail: 'Every Monday at 00:00 UTC.' },
  { label: 'Monthly reset', detail: 'The 1st of every month at 00:00 UTC. Yearly plans also reset monthly.' },
  { label: 'Warnings', detail: '80% amber warning, 90% persistent warning, 100% AI paused until the next reset.' },
  { label: 'Semantic cache', detail: 'Answers served from the semantic cache use 0 units.' },
  {
    label: 'Abuse limits',
    detail: 'The per-feature daily request limits stay in force separately and are set under Settings → AI.',
  },
];
