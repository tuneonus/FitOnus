import React from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  Text,
  View,
  type DimensionValue,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
  useWindowDimensions,
} from 'react-native';
import { Image, type ImageContentPosition } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowRight, ChevronLeft, ChevronRight, type LucideIcon } from 'lucide-react-native';
import { GLASS_MAX_LAYOUT_WIDTH } from '@/shared/theme/glass';
import { useGlassKit } from './glass.styles';
import { CardSheen, GlassGradient, PhotoFade } from './artwork';
import { RoundIconButton, GlassPill, type PillTone } from './controls';
import { BRAND } from '../../constants/brand';

/**
 * How far the centred content column sits in from each screen edge (0 on phones narrower than the 520 pt
 * column). Full-bleed artwork inside the column extends by this much to cover the whole screen width.
 */
export function useScreenBleed() {
  const { width } = useWindowDimensions();
  return Math.max(0, (width - Math.min(width, GLASS_MAX_LAYOUT_WIDTH)) / 2);
}

/** Height of the floating tab bar area, matching Screen's tab-root padding. */
export const tabBarClearance = (bottomInset: number) => Math.max(bottomInset, 12) + 96;

/**
 * Scrolling glass screen frame: themed background and status bar, centred max-width content, pull-to-refresh,
 * clearance for the tab bar and an optional keyboard-aware footer (e.g. a composer).
 */
export function GlassScreen({
  children,
  header,
  refreshControl,
  tabRoot = true,
  footer,
  scrollRef,
  onContentSizeChange,
}: {
  children: React.ReactNode;
  /** Full-bleed header (GlassHeader) rendered above the content sections. */
  header?: React.ReactNode;
  refreshControl?: React.ReactElement;
  /** Tab roots leave room for the floating tab bar. */
  tabRoot?: boolean;
  footer?: React.ReactNode;
  scrollRef?: React.Ref<React.ComponentRef<typeof ScrollView>>;
  onContentSizeChange?: () => void;
}) {
  const insets = useSafeAreaInsets();
  const { s, g } = useGlassKit();
  const bottom = footer ? 24 : tabRoot ? tabBarClearance(insets.bottom) : Math.max(insets.bottom + 20, 36);
  const body = (
    <>
      <ScrollView
        ref={scrollRef}
        style={s.flex}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[s.content, { paddingBottom: bottom }]}
        refreshControl={refreshControl}
        onContentSizeChange={onContentSizeChange}
      >
        {header}
        <View style={s.sections}>{children}</View>
      </ScrollView>
      {footer ? (
        <View style={[s.footer, { paddingBottom: tabRoot ? Math.max(insets.bottom, 12) + 84 : Math.max(insets.bottom, 16) }]}>
          {footer}
        </View>
      ) : null}
    </>
  );
  return (
    <View style={s.root}>
      <StatusBar barStyle={g.statusBar} />
      {footer ? (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={s.flex}>
          {body}
        </KeyboardAvoidingView>
      ) : (
        body
      )}
    </View>
  );
}

/** Transparent FitOnus mark, cropped tight from the launcher artwork (width : height). */
const BRAND_MARK = require('../../../../assets/images/brand-mark.png');
const BRAND_MARK_RATIO = 256 / 185;

/** The FitOnus mark and wordmark ("Fit" + amber "Onus"), drawn without a tile so it sits on any glass surface. */
export function BrandMark({ size = 26 }: { size?: number }) {
  const { s, u } = useGlassKit();
  const height = u(size * 0.82);
  return (
    <View style={s.brandRow} accessible accessibilityRole="image" accessibilityLabel={BRAND.productName}>
      <Image
        source={BRAND_MARK}
        style={{ width: height * BRAND_MARK_RATIO, height }}
        contentFit="contain"
        accessible={false}
      />
      <Text style={s.wordmark}>
        Fit<Text style={s.brandAccent}>Onus</Text>
      </Text>
    </View>
  );
}

export type HeaderPhoto = {
  source: number;
  /** Share of the header width the photo covers, anchored right. */
  width?: DimensionValue;
  /** Extra offset below the safe-area top. */
  top?: number;
  height?: number;
  /** Keeps the picture's proportions instead of filling down to the header's bottom. */
  aspectRatio?: number;
  /** Also fade the photo's top edge (for full-width backdrops). */
  fadeTop?: boolean;
  /** Fade the photo's left edge (default). Full-width backdrops turn this off so they cover the header. */
  fadeLeft?: boolean;
  contentPosition?: ImageContentPosition;
};

/**
 * Glass screen header: brand row (optional back button and actions), large title, subtitle and an optional
 * right-anchored photo that fades into the background. `children` render below the subtitle.
 */
export function GlassHeader({
  title,
  titleAccessory,
  subtitle,
  subtitleStyle,
  photo,
  onBack,
  actions,
  children,
  style,
}: {
  title?: string;
  /** Rendered on the title line, after the title (a badge, or a button pushed right with marginLeft: 'auto'). */
  titleAccessory?: React.ReactNode;
  subtitle?: string;
  subtitleStyle?: StyleProp<TextStyle>;
  photo?: HeaderPhoto;
  onBack?: (() => void) | undefined;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const insets = useSafeAreaInsets();
  const { s, u, g } = useGlassKit();
  const bleed = useScreenBleed();
  return (
    <View style={[s.hero, { paddingTop: insets.top + u(2) }, style]}>
      {photo ? (
        <View
          pointerEvents="none"
          style={[
            s.heroPhoto,
            { top: insets.top + (photo.top ?? 0), width: photo.width ?? '60%' },
            photo.height != null ? { height: photo.height, bottom: undefined } : null,
            photo.aspectRatio != null ? { aspectRatio: photo.aspectRatio, bottom: undefined } : null,
            // Reach the real screen edges even when the content column is narrower than the screen.
            { right: -bleed },
            photo.width === '100%' ? { left: -bleed, width: undefined } : null,
          ]}
        >
          <Image
            source={photo.source}
            style={s.fill}
            contentFit="cover"
            {...(photo.contentPosition ? { contentPosition: photo.contentPosition } : {})}
            accessible={false}
          />
          <PhotoFade left={photo.fadeLeft ?? true} />
          {photo.fadeTop ? (
            <GlassGradient
              stops={[
                [0, g.bg, 1],
                [0.3, g.bg, 0],
              ]}
            />
          ) : null}
        </View>
      ) : null}
      <View style={s.topRow}>
        {onBack ? <RoundIconButton icon={ChevronLeft} label="Go back" onPress={onBack} /> : null}
        <BrandMark />
        {actions ? <View style={s.actions}>{actions}</View> : null}
      </View>
      {title ? (
        <View style={s.titleRow}>
          <Text accessibilityRole="header" style={s.title}>
            {title}
          </Text>
          {titleAccessory}
        </View>
      ) : null}
      {subtitle ? <Text style={[s.subtitle, subtitleStyle]}>{subtitle}</Text> : null}
      {children}
    </View>
  );
}

/** Frosted glass card; `accent` adds the amber edge used for highlighted cards. */
export function GlassCard({
  children,
  accent = false,
  onPress,
  accessibilityLabel,
  style,
}: {
  children: React.ReactNode;
  accent?: boolean;
  onPress?: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { s } = useGlassKit();
  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        onPress={onPress}
        style={({ pressed }) => [s.card, accent && s.cardAccent, style, pressed && s.pressed]}
      >
        <CardSheen />
        {children}
      </Pressable>
    );
  }
  return (
    <View style={[s.card, accent && s.cardAccent, style]}>
      <CardSheen />
      {children}
    </View>
  );
}

/** Section title with an optional trailing link ("History →", "View All >"). */
export function GlassSectionHeader({
  title,
  actionLabel,
  onAction,
  arrow = 'arrow',
}: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  arrow?: 'arrow' | 'chevron';
}) {
  const { s, u, g } = useGlassKit();
  const Arrow = arrow === 'arrow' ? ArrowRight : ChevronRight;
  return (
    <View style={s.sectionHeader}>
      <Text accessibilityRole="header" style={s.sectionTitle}>
        {title}
      </Text>
      {actionLabel && onAction ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={actionLabel}
          onPress={onAction}
          style={({ pressed }) => [s.link, pressed && s.pressed]}
        >
          <Text style={s.linkText}>{actionLabel}</Text>
          <Arrow size={u(13)} color={g.muted} strokeWidth={2.2} />
        </Pressable>
      ) : null}
    </View>
  );
}

export type GlassRow = {
  key: string;
  icon: LucideIcon;
  /** Icon colour (a bright accent; adapted for light mode). */
  color: string;
  /** Icon tile colour (a dark tint; adapted for light mode). */
  tint: string;
  title: string;
  subtitle?: string | undefined;
  badge?: { text: string; tone?: PillTone } | undefined;
  onPress: () => void;
};

/** Grouped glass list of navigation rows: tinted icon tile, title, subtitle, badge and chevron. */
export function GlassList({ rows }: { rows: GlassRow[] }) {
  const { s, u, g } = useGlassKit();
  return (
    <View style={s.list}>
      <CardSheen />
      {rows.map((row, i) => {
        const Icon = row.icon;
        return (
          <React.Fragment key={row.key}>
            {i > 0 ? <View style={s.rowDivider} /> : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={[row.title, row.subtitle, row.badge?.text].filter(Boolean).join('. ')}
              onPress={row.onPress}
              style={({ pressed }) => [s.row, pressed && s.pressed]}
            >
              <View style={[s.rowIcon, { backgroundColor: g.tint(row.tint) }]}>
                <Icon size={u(17)} color={g.fg(row.color)} strokeWidth={2.1} />
              </View>
              <View style={s.flex}>
                <Text style={s.rowTitle}>{row.title}</Text>
                {row.subtitle ? (
                  <Text style={s.rowSubtitle} numberOfLines={2}>
                    {row.subtitle}
                  </Text>
                ) : null}
              </View>
              {row.badge ? (
                <GlassPill text={row.badge.text} tone={row.badge.tone ?? 'neutral'} style={s.rowBadge} />
              ) : null}
              <ChevronRight size={u(15)} color={g.ink} strokeWidth={2.2} />
            </Pressable>
          </React.Fragment>
        );
      })}
    </View>
  );
}
