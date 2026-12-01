import { Linking, Alert } from 'react-native';
import { openUrlWith } from './open-url-logic';

/**
 * Opens a URL: web links in an in-app browser tab (system browser as fallback), other links in their app.
 * Shows a user-visible alert if the URL cannot be opened.
 */
export async function openUrl(url: string): Promise<void> {
  const result = await openUrlWith(url, {
    canOpenURL: (u) => Linking.canOpenURL(u),
    openURL: (u) => Linking.openURL(u),
    // Loaded on demand: a build without the native module falls back to the system browser instead of failing to start.
    // createTask: false keeps the tab in the app's own Android task. The default (a new task through a proxy
    // activity) switches tasks, flashing the launcher on open and redrawing the app when the tab closes.
    openInAppBrowser: async (u) =>
      (await import('expo-web-browser')).openBrowserAsync(u, {
        showTitle: true,
        enableBarCollapsing: true,
        createTask: false,
      }),
  });
  if (result === 'unsupported') {
    Alert.alert('Cannot open link', 'This link could not be opened on your device.', [{ text: 'OK' }]);
  } else if (result === 'failed') {
    Alert.alert(
      'Cannot open link',
      'Something went wrong while opening the link. Please try again later.',
      [{ text: 'OK' }],
    );
  }
}
