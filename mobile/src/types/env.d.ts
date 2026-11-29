declare namespace NodeJS {
  export interface ProcessEnv {
    EXPO_PUBLIC_API_URL: string;
    /** RevenueCat Test Store public SDK key (`test_…`); development builds only (M08-A). */
    EXPO_PUBLIC_REVENUECAT_TEST_STORE_API_KEY?: string;
  }
}
