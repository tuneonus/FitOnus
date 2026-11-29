import React from 'react';
import { View } from 'react-native';
import { CalendarDays } from 'lucide-react-native';
import { GlassHeader, RoundIconButton } from '@/shared/components/glass';

export function ActivityHero({ onCalendar }: { onCalendar: () => void }) {
  const date = new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date());

  return (
    <GlassHeader
      title="Activity"
      subtitle={date}
      photo={{ source: require('../../../../assets/images/activity-hero.jpg'), width: '60%' }}
      titleAccessory={
        <View style={{ marginLeft: 'auto' }}>
          <RoundIconButton icon={CalendarDays} label="Step history" onPress={onCalendar} />
        </View>
      }
    />
  );
}
