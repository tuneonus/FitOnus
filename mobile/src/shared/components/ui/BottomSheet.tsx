import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  TouchableWithoutFeedback,
  BackHandler,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { GestureDetector, Gesture } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  runOnJS,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import { X } from 'lucide-react-native';
import { useGlass } from '@/shared/theme/use-glass';
import { useTheme } from '@/hooks/use-theme';
import {
  SHEET_CLOSE_MS,
  SHEET_OPEN_MS,
  SHEET_SPRING,
  sheetBackdropOpacity,
  shouldDismissSheet,
} from '../../../app/navigation/screenMotion';

export type BottomSheetProps = {
  open?: boolean;
  visible?: boolean;
  isOpen?: boolean;
  onClose: () => void;
  title?: string | undefined;
  description?: string | undefined;
  children: React.ReactNode;
  footer?: React.ReactNode;
};

export function BottomSheet({
  open,
  visible,
  isOpen,
  onClose,
  title,
  description,
  children,
  footer,
}: BottomSheetProps) {
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { colors } = useTheme();
  const g = useGlass();
  const reducedMotion = useReducedMotion();
  const isSheetOpen = open ?? visible ?? isOpen ?? false;
  // The Modal itself does not animate (its "slide" moved the dim backdrop up with the sheet). `progress` slides the
  // sheet up by its own measured height and fades the backdrop in with it (0 closed, 1 open); `drag` is the finger's
  // pull-down on top of that. The Modal stays mounted until the close slide has finished, however it was closed.
  const [mounted, setMounted] = useState(false);
  const progress = useSharedValue(0);
  const drag = useSharedValue(0);
  /** The sheet's height; the window height until it is measured, so the first frame is off screen. */
  const sheetHeight = useSharedValue(height);
  const isDismissing = useSharedValue(false);
  /** True only while a drag is in progress: a tap on the close button must not spring the sheet back up. */
  const isDragging = useSharedValue(false);

  useEffect(() => {
    if (isSheetOpen) {
      if (!mounted) {
        progress.set(0);
        drag.set(0);
        isDismissing.set(false);
        setMounted(true);
        return;
      }
      // Mounted (or reopened during the close slide): slide up.
      isDismissing.set(false);
      drag.set(0);
      progress.set(
        withTiming(1, {
          duration: reducedMotion ? 0 : SHEET_OPEN_MS,
          easing: Easing.out(Easing.cubic),
        }),
      );
      return;
    }
    if (!mounted) return;
    progress.set(
      withTiming(
        0,
        { duration: reducedMotion ? 0 : SHEET_CLOSE_MS, easing: Easing.in(Easing.cubic) },
        (finished) => {
          // Not finished: the sheet was reopened during the close slide and stays up.
          if (finished) runOnJS(setMounted)(false);
        },
      ),
    );
  }, [isSheetOpen, mounted, reducedMotion, progress, drag, isDismissing]);

  // Screens often clear what the sheet shows as they close it (the selected item becomes null). Keep showing the
  // last open content until the close slide has finished, so the sheet does not empty and shrink on its way down.
  const lastOpenContent = useRef({ title, description, children, footer });
  useEffect(() => {
    if (isSheetOpen) lastOpenContent.current = { title, description, children, footer };
  });
  // eslint-disable-next-line react-hooks/refs -- only read while closing, after the last open render was stored
  const content = isSheetOpen ? { title, description, children, footer } : lastOpenContent.current;

  // Handle hardware back press on Android
  useEffect(() => {
    if (!isSheetOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => sub.remove();
  }, [isSheetOpen, onClose]);

  const panGesture = Gesture.Pan()
    .activeOffsetY([0, 8])
    .failOffsetY([-15, 0])
    .maxPointers(1)
    .onStart(() => {
      isDragging.set(true);
    })
    .onUpdate((event) => {
      if (!isDismissing.get()) {
        drag.set(Math.max(0, event.translationY));
      }
    })
    .onEnd((event) => {
      isDragging.set(false);
      if (isDismissing.get()) return;
      const targetHeight = sheetHeight.get();
      if (shouldDismissSheet(drag.get(), event.velocityY, targetHeight)) {
        // Slide the rest of the way out, then close: the sheet is already off screen, so it does not move again.
        isDismissing.set(true);
        drag.set(
          withTiming(
            targetHeight,
            { duration: reducedMotion ? 0 : 180, easing: Easing.out(Easing.cubic) },
            (finished) => {
              if (finished) runOnJS(onClose)();
            },
          ),
        );
      } else {
        drag.set(withSpring(0, SHEET_SPRING));
      }
    })
    .onFinalize(() => {
      // A drag cut off without onEnd (for example, cancelled by the system) returns to open.
      if (isDragging.get() && !isDismissing.get()) {
        drag.set(withSpring(0, SHEET_SPRING));
      }
      isDragging.set(false);
    });

  const sheetAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ translateY: (1 - progress.value) * sheetHeight.value + drag.value }],
  }));

  const backdropAnimatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value * sheetBackdropOpacity(drag.value, sheetHeight.value),
  }));

  return (
    <Modal visible={mounted} transparent animationType="none" onRequestClose={onClose}>
      <View style={styles.overlay}>
        <TouchableWithoutFeedback onPress={onClose}>
          <Animated.View style={[styles.backdrop, backdropAnimatedStyle]} />
        </TouchableWithoutFeedback>

        <Animated.View
          onLayout={(e) => {
            const h = e.nativeEvent.layout.height;
            if (h > 0) sheetHeight.set(h);
          }}
          style={[
            styles.sheetContainer,
            {
              backgroundColor: colors.surface,
              borderColor: g.line,
              paddingBottom: Math.max(insets.bottom, 16),
            },
            sheetAnimatedStyle,
          ]}
        >
          {/* Draggable Handle & Header */}
          <GestureDetector gesture={panGesture}>
            <View style={styles.dragZone}>
              {/* Handle */}
              <View style={styles.handleContainer}>
                <View
                  style={[
                    styles.handle,
                    { backgroundColor: 'rgba(128, 128, 128, 0.25)' },
                  ]}
                />
              </View>

              {/* Header */}
              {(content.title || content.description) && (
                <View style={styles.header}>
                  <View style={styles.headerTitles}>
                    {content.title ? (
                      <Text style={[styles.title, { color: colors.ink }]}>
                        {content.title}
                      </Text>
                    ) : null}
                    {content.description ? (
                      <Text style={[styles.description, { color: colors.muted }]}>
                        {content.description}
                      </Text>
                    ) : null}
                  </View>

                  <TouchableOpacity
                    onPress={onClose}
                    activeOpacity={0.7}
                    style={[styles.closeButton, { backgroundColor: g.field(0.85), borderWidth: 1, borderColor: g.line }]}
                  >
                    <X size={18} color={colors.ink} />
                  </TouchableOpacity>
                </View>
              )}
            </View>
          </GestureDetector>

          {/* Body */}
          <ScrollView
            style={styles.body}
            contentContainerStyle={styles.bodyContent}
            showsVerticalScrollIndicator={false}
          >
            {content.children}
          </ScrollView>

          {/* Footer */}
          {content.footer && (
            <View
              style={[
                styles.footer,
                { borderTopColor: colors.line },
              ]}
            >
              {content.footer}
            </View>
          )}
        </Animated.View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  dragZone: {
    width: '100%',
  },
  sheetContainer: {
    maxHeight: '88%',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderWidth: 1,
    borderBottomWidth: 0,
    overflow: 'hidden',
  },
  handleContainer: {
    alignItems: 'center',
    paddingVertical: 10,
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  headerTitles: {
    flex: 1,
    marginRight: 12,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  description: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },
  closeButton: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flexGrow: 0,
  },
  bodyContent: {
    paddingHorizontal: 20,
    paddingVertical: 8,
  },
  footer: {
    borderTopWidth: 1,
    paddingHorizontal: 20,
    paddingTop: 12,
  },
});
