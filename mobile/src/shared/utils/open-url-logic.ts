/** Native boundaries for opening a link, injected so the fallback order can be tested without React Native. */
export type OpenUrlDeps = {
  canOpenURL: (url: string) => Promise<boolean>;
  openURL: (url: string) => Promise<unknown>;
  /** An in-app browser tab (Custom Tabs / SFSafariViewController), when available in this build. */
  openInAppBrowser: (url: string) => Promise<unknown>;
};

export type OpenUrlResult = 'opened' | 'unsupported' | 'failed';

const isWebUrl = (url: string) => /^https?:\/\//i.test(url);

/**
 * Web links open inside the app in a browser tab (Custom Tabs / SFSafariViewController), then fall back to the
 * system browser. They skip `canOpenURL`: on Android it answers false whenever the installed build (or Expo Go)
 * lacks a matching `<queries>` entry, even though a browser can open the link. Other schemes (mailto:, tel:) still
 * check first, since no browser applies.
 */
export async function openUrlWith(url: string, deps: OpenUrlDeps): Promise<OpenUrlResult> {
  if (isWebUrl(url)) {
    try {
      await deps.openInAppBrowser(url);
      return 'opened';
    } catch {
      try {
        await deps.openURL(url);
        return 'opened';
      } catch {
        return 'failed';
      }
    }
  }
  try {
    if (!(await deps.canOpenURL(url))) return 'unsupported';
    await deps.openURL(url);
    return 'opened';
  } catch {
    return 'failed';
  }
}
