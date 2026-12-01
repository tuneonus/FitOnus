import React from 'react';
import { Alert, RefreshControl, Text, View } from 'react-native';
import { CircleCheck, CircleX, Clock, Send, type LucideIcon } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import {
  GlassButton,
  GlassCard,
  GlassEmpty,
  GlassError,
  GlassHeader,
  GlassPill,
  GlassScreen,
  GlassSkeleton,
} from '@/shared/components/glass';
import { showToast } from '@/shared/stores/toastStore';
import { useAccessRequests, useCancelAccessRequest } from '../hooks/use-subscription';
import type { AccessRequest, AccessRequestStatus } from '../types/subscription';
import { accessRequestErrorMessage, accessRequestPill } from '../utils/access-requests';
import { formatFullDate } from '../utils/subscription-format';
import { useSubscriptionStyles } from './subscription.styles';

function RequestCard({ request, onCancel, cancelling }: { request: AccessRequest; onCancel: () => void; cancelling: boolean }) {
  const { s, u, g } = useSubscriptionStyles();
  const pill = accessRequestPill(request.status);
  const LOOK: Record<AccessRequestStatus, { icon: LucideIcon; color: string; tint: string }> = {
    pending: { icon: Clock, color: g.amber, tint: '#16335E' },
    approved: { icon: CircleCheck, color: g.green, tint: '#15402B' },
    rejected: { icon: CircleX, color: g.muted, tint: '#2A2F3A' },
    cancelled: { icon: CircleX, color: g.muted, tint: '#2A2F3A' },
  };
  const look = LOOK[request.status] ?? LOOK.cancelled;
  const Icon = look.icon;
  const decided = request.decidedAt ? formatFullDate(request.decidedAt) : null;
  const when =
    request.status === 'approved'
      ? `Approved ${decided}`
      : request.status === 'rejected'
        ? `Declined ${decided}`
        : request.status === 'cancelled'
          ? `Cancelled ${decided}`
          : `Sent ${formatFullDate(request.createdAt)}`;

  return (
    <GlassCard accent={request.status === 'pending'}>
      <View
        style={[s.row, s.gapMd]}
        accessible
        accessibilityLabel={`${request.requestedPlan.name} request, ${pill.text}, ${decided ? when : `sent ${formatFullDate(request.createdAt)}`}`}
      >
        <View style={[s.featureTile, { backgroundColor: g.tint(look.tint) }]}>
          <Icon size={u(16)} color={g.fg(look.color)} strokeWidth={2.1} />
        </View>
        <View style={s.flex}>
          <Text style={s.featureName} numberOfLines={1}>
            {request.requestedPlan.name} access
          </Text>
          <Text style={s.caption}>{decided ? when : `Sent ${formatFullDate(request.createdAt)}`}</Text>
        </View>
        <GlassPill text={pill.text} tone={pill.tone} />
      </View>

      {request.message ? (
        <>
          <View style={s.divider} />
          <Text style={s.caption}>Your note</Text>
          <Text style={s.body}>{request.message}</Text>
        </>
      ) : null}

      {request.status === 'rejected' && request.rejectionReason ? (
        <>
          <View style={s.divider} />
          <Text style={s.caption}>Reason from the FitOnus team</Text>
          <Text style={s.body}>{request.rejectionReason}</Text>
        </>
      ) : null}

      {request.status === 'approved' ? (
        <>
          <View style={s.divider} />
          <Text style={s.body}>Your {request.requestedPlan.name} plan is active. Enjoy the larger AI allowance.</Text>
        </>
      ) : null}

      {request.status === 'pending' ? (
        <GlassButton
          title={cancelling ? 'Cancelling…' : 'Cancel Request'}
          variant="ghost"
          disabled={cancelling}
          onPress={onCancel}
          style={s.cta}
        />
      ) : null}
    </GlassCard>
  );
}

/** The member's access requests, newest first, with cancellation of the pending one. */
export function AccessRequestsScreen() {
  const { u, g } = useSubscriptionStyles();
  const { goBack, navigate } = useNavigation();
  const requests = useAccessRequests();
  const cancel = useCancelAccessRequest();

  const confirmCancel = (request: AccessRequest) => {
    Alert.alert('Cancel this request?', `Your ${request.requestedPlan.name} request will be withdrawn.`, [
      { text: 'Keep', style: 'cancel' },
      {
        text: 'Cancel Request',
        style: 'destructive',
        onPress: () =>
          cancel.mutate(request.id, {
            onSuccess: () => showToast({ message: 'Request cancelled.' }),
            onError: (error) => showToast({ message: accessRequestErrorMessage(error, 'Couldn’t cancel the request.') }),
          }),
      },
    ]);
  };

  let body: React.ReactNode;
  if (requests.isPending) {
    body = (
      <View style={{ gap: u(10) }}>
        {[0, 1].map((i) => (
          <GlassSkeleton key={i} height={u(72)} />
        ))}
      </View>
    );
  } else if (requests.isError) {
    body = <GlassError body="We couldn’t load your requests." onRetry={() => void requests.refetch()} />;
  } else if (requests.available === false) {
    body = (
      <GlassCard>
        <GlassEmpty
          icon={Send}
          title="Plan requests aren’t available yet"
          body="Your requests for Plus or Pro will appear here once requests are switched on."
        />
      </GlassCard>
    );
  } else if (!requests.items?.length) {
    body = (
      <>
        <GlassCard>
          <GlassEmpty
            icon={Send}
            title="No requests yet"
            body="Ask the FitOnus team for Plus or Pro access from Choose Your Plan."
          />
        </GlassCard>
        <GlassButton title="Choose a Plan" variant="outline" onPress={() => navigate('plans')} />
      </>
    );
  } else {
    body = (
      <View style={{ gap: u(12) }}>
        {requests.items.map((r) => (
          <RequestCard
            key={r.id}
            request={r}
            cancelling={cancel.isPending && cancel.variables === r.id}
            onCancel={() => confirmCancel(r)}
          />
        ))}
      </View>
    );
  }

  return (
    <GlassScreen
      tabRoot={false}
      header={<GlassHeader onBack={goBack} title="Plan Requests" subtitle="Your requests for Plus and Pro" />}
      refreshControl={
        <RefreshControl
          refreshing={requests.isRefetching}
          onRefresh={() => void requests.refetch()}
          tintColor={g.orange}
          colors={[g.orange]}
        />
      }
    >
      {body}
    </GlassScreen>
  );
}
