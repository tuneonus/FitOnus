import React from 'react';
import { RefreshControl, Text, View } from 'react-native';
import { Gift, Receipt, RotateCcw } from 'lucide-react-native';
import { useNavigation } from '@/app/navigation/NavigationContext';
import {
  GlassButton,
  GlassCard,
  GlassEmpty,
  GlassError,
  GlassHeader,
  GlassPill,
  GlassScreen,
  GlassSectionHeader,
  GlassSkeleton,
} from '@/shared/components/glass';
import { useBillingHistory } from '../hooks/use-subscription';
import type { BillingRecord } from '../types/subscription';
import { billingAmount, billingRecordTitle, billingStatusPill, formatFullDate } from '../utils/subscription-format';
import { useSubscriptionStyles } from './subscription.styles';

function RecordRow({ record }: { record: BillingRecord }) {
  const { s, u, g } = useSubscriptionStyles();
  const pill = billingStatusPill(record);
  const look =
    record.recordType === 'complimentary'
      ? { icon: Gift, color: g.green, tint: '#15402B' }
      : record.recordType === 'refund'
        ? { icon: RotateCcw, color: g.blue, tint: '#16335E' }
        : { icon: Receipt, color: g.amber, tint: '#16335E' };
  const Icon = look.icon;
  const title = billingRecordTitle(record);
  const amount = billingAmount(record);
  return (
    <View
      style={[s.row, s.gapMd, s.featureRow]}
      accessible
      accessibilityLabel={`${title}, ${formatFullDate(record.occurredAt)}, ${amount}, ${pill.text}`}
    >
      <View style={[s.featureTile, { backgroundColor: g.tint(look.tint) }]}>
        <Icon size={u(16)} color={g.fg(look.color)} strokeWidth={2.1} />
      </View>
      <View style={s.flex}>
        <Text style={s.featureName} numberOfLines={1}>
          {title}
        </Text>
        <Text style={s.caption} numberOfLines={2}>
          {formatFullDate(record.occurredAt)}
          {record.description ? ` · ${record.description}` : ''}
        </Text>
      </View>
      <View style={{ alignItems: 'flex-end', gap: u(4) }}>
        <Text style={s.statSmall}>{amount}</Text>
        <GlassPill text={pill.text} tone={pill.tone} />
      </View>
    </View>
  );
}

/** Payments, refunds and complimentary grants, newest first, grouped by year. */
export function BillingHistoryScreen() {
  const { s, u, g } = useSubscriptionStyles();
  const { goBack } = useNavigation();
  const history = useBillingHistory();

  const first = history.data?.pages[0];
  const records = (history.data?.pages ?? []).flatMap((p) => (p.available ? p.data.items : []));
  const byYear = records.reduce<Map<number, BillingRecord[]>>((map, r) => {
    const year = new Date(r.occurredAt).getFullYear();
    map.set(year, [...(map.get(year) ?? []), r]);
    return map;
  }, new Map());

  let body: React.ReactNode;
  if (history.isPending) {
    body = (
      <View style={{ gap: u(10) }}>
        {[0, 1, 2].map((i) => (
          <GlassSkeleton key={i} height={u(58)} />
        ))}
      </View>
    );
  } else if (history.isError) {
    body = <GlassError body="We couldn’t load your billing history." onRetry={() => void history.refetch()} />;
  } else if (!first?.available) {
    body = (
      <GlassCard>
        <GlassEmpty
          icon={Receipt}
          title="Billing history isn’t available yet"
          body="Payments and complimentary grants will appear here once billing is switched on."
        />
      </GlassCard>
    );
  } else if (!records.length) {
    body = (
      <GlassCard>
        <GlassEmpty
          icon={Receipt}
          title="No billing records yet"
          body="Payments and complimentary grants from the FitOnus team appear here."
        />
      </GlassCard>
    );
  } else {
    body = (
      <>
        {[...byYear.entries()].map(([year, items]) => (
          <View key={year} style={{ gap: u(8) }}>
            <GlassSectionHeader title={Number.isNaN(year) ? 'Undated' : String(year)} />
            <GlassCard style={{ paddingVertical: u(4) }}>
              {items.map((r, i) => (
                <View key={r.id}>
                  {i > 0 ? <View style={[s.divider, { marginVertical: 0 }]} /> : null}
                  <RecordRow record={r} />
                </View>
              ))}
            </GlassCard>
          </View>
        ))}
        {history.hasNextPage ? (
          <GlassButton
            title={history.isFetchingNextPage ? 'Loading…' : 'Load More'}
            variant="ghost"
            disabled={history.isFetchingNextPage}
            onPress={() => void history.fetchNextPage()}
          />
        ) : null}
      </>
    );
  }

  return (
    <GlassScreen
      tabRoot={false}
      header={<GlassHeader onBack={goBack} title="Billing History" subtitle="Payments and complimentary grants" />}
      refreshControl={
        <RefreshControl
          refreshing={history.isRefetching && !history.isFetchingNextPage}
          onRefresh={() => void history.refetch()}
          tintColor={g.orange}
          colors={[g.orange]}
        />
      }
    >
      {body}
    </GlassScreen>
  );
}
