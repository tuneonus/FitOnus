'use client';

import React, { useState } from 'react';
import { ChartColumn, CreditCard, Gauge, Inbox, Info, ScrollText, Users } from 'lucide-react';
import { AdminLayout } from '@/components/layout/AdminLayout';
import { TabBar, type TabItem } from '@/components/ui/TabBar';
import { SUBSCRIPTIONS_TABS, type SubscriptionsTab } from '../constants';
import { AccessRequestsTab } from './AccessRequestsTab';
import { AllowancesTab } from './AllowancesTab';
import { AnalyticsTab } from './AnalyticsTab';
import { HistoryTab } from './HistoryTab';
import { MembersTab } from './MembersTab';
import { PlansTab } from './PlansTab';

const TAB_ICONS: Record<SubscriptionsTab, React.ReactNode> = {
  members: <Users className="h-3.5 w-3.5" />,
  plans: <CreditCard className="h-3.5 w-3.5" />,
  allowances: <Gauge className="h-3.5 w-3.5" />,
  requests: <Inbox className="h-3.5 w-3.5" />,
  analytics: <ChartColumn className="h-3.5 w-3.5" />,
  history: <ScrollText className="h-3.5 w-3.5" />,
};

const TABS: TabItem<SubscriptionsTab>[] = SUBSCRIPTIONS_TABS.map((tab) => ({ ...tab, icon: TAB_ICONS[tab.id] }));

export function SubscriptionsView() {
  const [activeTab, setActiveTab] = useState<SubscriptionsTab>('members');

  return (
    <AdminLayout title="Subscriptions" subtitle="Plans, complimentary access, AI allowances and billing history.">
      <div className="space-y-6">
        <div role="status" className="alert alert-info">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-ink-400" />
          <span>
            Changes here apply immediately and are recorded in the audit log. Only complimentary (manual) subscriptions
            can be changed. Price editing, access requests and subscription analytics need backend APIs that are not
            built yet, so they stay disabled.
          </span>
        </div>

        <TabBar tabs={TABS} active={activeTab} onChange={setActiveTab} ariaLabel="Subscription sections" />

        {activeTab === 'members' && <MembersTab />}
        {activeTab === 'plans' && <PlansTab />}
        {activeTab === 'allowances' && <AllowancesTab />}
        {activeTab === 'requests' && <AccessRequestsTab />}
        {activeTab === 'analytics' && <AnalyticsTab />}
        {activeTab === 'history' && <HistoryTab />}
      </div>
    </AdminLayout>
  );
}
