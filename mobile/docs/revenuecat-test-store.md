# RevenueCat Test Store (M08-A)

Development and testing only. The app can buy Plus and Pro through RevenueCat's Test Store. No real payment is taken,
and Google Play is not involved. The backend webhook that turns a purchase into a FitOnus subscription (M08-B) is
described in [backend/docs/revenuecat-webhook.md](../../backend/docs/revenuecat-webhook.md).

## Rules

- **The backend decides access.** After a purchase or restore the app re-reads `GET /subscriptions/me` (5 tries, 2 s
  apart). The plan changes only when the backend reports a `revenuecat` subscription at or above the purchased tier.
  When the webhook is not configured, or is slower than the polling, the purchase ends with "Purchase received. Your
  plan will update once FitOnus confirms it." The app never writes a plan from the store's answer.
- **Identity.** RevenueCat's app user ID is the FitOnus `users.id`. The SDK is configured only after sign-in, with that
  ID, never anonymously (`BillingIdentityHost` in `AppShell`). Signing out calls `Purchases.logOut()`. A different
  member signing in calls `Purchases.logIn(newId)`.
- **Admin grants stay.** Complimentary grants (`provider: 'manual'`) are shown as before and never count as a confirmed
  purchase. The app offers a purchase only for a plan above the member's current backend tier.
- **Gating.** The Test Store is used only in a development build (`__DEV__`) whose
  `EXPO_PUBLIC_REVENUECAT_TEST_STORE_API_KEY` starts with `test_`, and only when `EXPO_PUBLIC_REVENUECAT_STORE` is
  unset or `test_store`. Release, preview and store builds never use it. Google Play billing (M08-C) is selected with
  `EXPO_PUBLIC_REVENUECAT_STORE=play_store`; see [google-play-billing.md](google-play-billing.md). Without a store the
  screens keep the access-request flow unchanged.

## Code

| File | Purpose |
| --- | --- |
| `src/features/subscription/billing/billing-logic.ts` | Package and entitlement identifiers, error mapping, backend confirmation polling (no SDK import; unit tested) |
| `src/features/subscription/billing/revenuecat-client.ts` | The only module that imports `react-native-purchases`: configure, logIn/logOut, offerings, purchase, restore, manage |
| `src/features/subscription/billing/use-billing.ts` | TanStack Query hooks used by the screens |
| `src/features/subscription/billing/BillingIdentityHost.tsx` | Keeps the RevenueCat user in step with auth |
| `screens/PlansScreen.tsx` | "Subscribe to Plus · ₹99" for an upgrade when the package exists, plus "Restore Purchases" |
| `screens/SubscriptionScreen.tsx` | "Manage or Cancel Subscription" (store subscriptions) and "Restore Purchases" rows |
| `tests/subscription-billing.test.ts` | Gating, package lookup, errors, backend-only confirmation |

## RevenueCat dashboard

1. **Project and key.** In the FitOnus project, open *Apps & providers → Test Store*. Copy its public API key
   (`test_…`). It is a public SDK key, not a secret key.
2. **Products** (Test Store → Products). The backend maps these exact identifiers to plans (migrations 0040 and
   0041). The project's products use the unprefixed identifiers. The `fitonus_*` identifiers from 0040 are also
   accepted. Another identifier is ignored by the webhook unless a mapping row is added:

   | Product ID | Also accepted | Duration | Price |
   | --- | --- | --- | --- |
   | `plus_monthly` | `fitonus_plus_monthly` | 1 month | ₹99 |
   | `plus_yearly` | `fitonus_plus_yearly` | 1 year | ₹999 |
   | `pro_monthly` | `fitonus_pro_monthly` | 1 month | ₹199 |
   | `pro_yearly` | `fitonus_pro_yearly` | 1 year | ₹1,999 |

   The webhook bills at the event's price and currency. A Test Store product priced in USD records USD billing rows.

3. **Entitlements** (Product catalog → Entitlements). The identifiers must match `REVENUECAT_ENTITLEMENTS`:
   `plus` with both Plus products attached, and `pro` with both Pro products attached.
4. **Offering** (Product catalog → Offerings). Create an offering with identifier `default` and mark it *current*. Add
   four packages with **custom** identifiers that match `REVENUECAT_PACKAGES`: `plus_monthly`, `plus_yearly`,
   `pro_monthly`, `pro_yearly`. Attach the matching product to each package. The app looks packages up by these
   identifiers, so the same offering works once Google Play products are added. A development build logs
   `[billing] RevenueCat offering is missing packages: …` when one is absent.
5. **Restore behavior** (Project settings → General). Choose *Keep with original App User ID*. This setting stops a
   restore from moving a purchase between FitOnus accounts.
6. **Webhook.** See [backend/docs/revenuecat-webhook.md](../../backend/docs/revenuecat-webhook.md#revenuecat-dashboard).

## Development build

The SDK has native code. Use a development build. In Expo Go it falls back to RevenueCat's browser mode, which is
not the supported path.

1. Put the key in `mobile/.env` (git-ignored): `EXPO_PUBLIC_REVENUECAT_TEST_STORE_API_KEY=test_…`.
2. Build and install a development client:
   - Local: `npm --prefix mobile run build:android` (`expo run:android`; regenerates the native project with the new
     module), or
   - EAS: `eas build --profile development --platform android`. Set the key for the `development` environment with
     `eas env:create` first, because `.env` is not uploaded.
3. Start Metro for the dev client: `npx expo start --dev-client` from `mobile/`. The `npm start` script uses `--go`.
4. Sign in, open *Profile → Subscription → Change Plan*, pick Plus or Pro, then tap *Subscribe*. The Test Store sheet
   lets you choose a successful, failed or cancelled purchase.

No Expo config plugin is needed. Autolinking adds the module, and the library's Android manifest adds the billing
permission.

## Purchase, restore and cancellation behaviour

| Situation | What the member sees |
| --- | --- |
| Purchase succeeds, backend confirms | "You're on Plus now.", then the Subscription screen |
| Purchase succeeds, backend not updated yet (webhook missing or slow) | "Purchase received. Your plan will update once FitOnus confirms it." |
| Member cancels the store sheet | "Purchase cancelled. You haven't been charged." |
| Payment pending | "Your payment is pending…" |
| Already subscribed / receipt on another account | Restore hint / "belongs to a different FitOnus account" |
| Network, store or configuration error | A short retry or setup message (`classifyPurchaseError`) |
| Restore with no active entitlement | "No purchases to restore for this account." |
| Cancel subscription | Opens the store's management URL. The Test Store has none, so the app says to cancel from the RevenueCat dashboard (*Customers → the member → subscription*). The plan stays until the backend reports the change. |

## Not covered

- Google Play products, plan changes and release builds are covered in [google-play-billing.md](google-play-billing.md).
- Overlapping complimentary and paid subscriptions are resolved by the backend: the higher plan applies, and a grant
  that is still valid takes over when the purchase ends (see the backend webhook guide).
