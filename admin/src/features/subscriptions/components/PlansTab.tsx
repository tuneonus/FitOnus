'use client';

import React from 'react';
import { CreditCard, Pencil } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { Badge } from '@/components/ui/Badge';
import { ErrorState } from '@/components/ui/ErrorState';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { subscriptionsApi } from '../api';
import { useAdminResource } from '../hooks/useAdminResource';
import { formatMoney, formatNumber } from '../utils/format';
import { GatedActions } from './GatedActions';

export function PlansTab() {
  const catalogue = useAdminResource('plans', subscriptionsApi.getPlans);

  return (
    <Panel
      icon={<CreditCard />}
      title="Plans and pricing"
      description="The plan catalogue in tier order, with active monthly and yearly prices and allowance limits."
    >
      <div className="space-y-4">
        {catalogue.error ? (
          <ErrorState compact title="Plans could not be loaded" message={catalogue.error} onRetry={() => void catalogue.reload()} />
        ) : !catalogue.data ? (
          <LoadingSpinner label="Loading plans…" />
        ) : (
          <div className="table-shell">
            <div className="table-scroll">
              <table className="data-table min-w-[640px]">
                <thead>
                  <tr>
                    <th scope="col" className="pl-5">Plan</th>
                    <th scope="col" className="text-right">Monthly</th>
                    <th scope="col" className="text-right">Yearly</th>
                    <th scope="col">Allowance</th>
                    <th scope="col" className="pr-5">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {[...catalogue.data]
                    .sort((a, b) => a.plan.tierRank - b.plan.tierRank)
                    .map(({ plan, prices, allowancePolicies }) => {
                      const price = (period: 'monthly' | 'yearly') => {
                        const match = prices.find((p) => p.billingPeriod === period);
                        return match ? formatMoney(match.amountMinor, match.currency) : '—';
                      };
                      const limits = allowancePolicies
                        .filter((p) => p.isActive)
                        .map((p) => p.isEnforced
                          ? `${formatNumber(p.unitLimit)} / ${p.period === 'daily' ? 'day' : p.period === 'weekly' ? 'week' : 'month'}`
                          : `${p.period}: tracking only`);
                      return (
                        <tr key={plan.code}>
                          <td className="pl-5">
                            <p className="font-medium text-ink-100">{plan.name}</p>
                            <p className="text-xs text-ink-400">{plan.description ?? plan.code}</p>
                          </td>
                          <td className="text-right">{price('monthly')}</td>
                          <td className="text-right">{price('yearly')}</td>
                          <td className="text-xs text-ink-300">{limits.length ? limits.join(' · ') : 'No unit limit'}</td>
                          <td className="pr-5">
                            <div className="flex flex-wrap gap-1">
                              <Badge variant={plan.isActive ? 'active' : 'neutral'}>{plan.isActive ? 'Active' : 'Inactive'}</Badge>
                              {plan.isDefault ? <Badge variant="info">Default</Badge> : null}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          </div>
        )}
        <GatedActions actions={[{ label: 'Edit prices', icon: Pencil, capability: 'editPrices' }]} />
      </div>
    </Panel>
  );
}
