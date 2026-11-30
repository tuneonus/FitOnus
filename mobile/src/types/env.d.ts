declare namespace NodeJS {
  export interface ProcessEnv {
    EXPO_PUBLIC_API_URL: string;
    /** RevenueCat Test Store public SDK key (`test_…`); development builds only (M08-A). */
    EXPO_PUBLIC_REVENUECAT_TEST_STORE_API_KEY?: string;
    /** Store this build sells through: `test_store` (default, development builds), `play_store` (Android) or `none` (M08-C). */
    EXPO_PUBLIC_REVENUECAT_STORE?: string;
    /** RevenueCat Google Play public SDK key (`goog_…`); used when EXPO_PUBLIC_REVENUECAT_STORE=play_store (M08-C). */
    EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY?: string;
  }
}
