import React from 'react';
import { Inbox } from 'lucide-react';
import { Panel } from '@/components/ui/Panel';
import { UnavailableState } from './UnavailableState';

export function AccessRequestsTab() {
  return (
    <Panel
      icon={<Inbox />}
      title="Access requests"
      description="Members' requests for Plus or Pro access, for review by the FitOnus team."
    >
      <UnavailableState
        capability="accessRequests"
        title="Access requests not available yet"
        detail="Requests and their approve and decline actions will appear here. The app's Request Access button stays disabled until then."
      />
    </Panel>
  );
}
