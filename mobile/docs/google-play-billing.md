# Google Play billing through RevenueCat (M08-C)

FitOnus sells Plus and Pro through Google Play using the RevenueCat integration that already handles the Test Store
([revenuecat-test-store.md](revenuecat-test-store.md)). The backend webhook is described in
[backend/docs/revenuecat-webhook.md](../../backend/docs/revenuecat-webhook.md).

Current scope: **Google Play sandbox (license testers) on the development package `com.tuneonus.onusfit`.** The
production package `com.tuneonus.fitonus` is on hold. Nothing here changes the existing Play listing, Firebase
(`google-services.json`) or EAS configuration. The Play-specific setup is added next to them.

## How the pieces fit

| Piece | Development (now) | Production (on hold) |
| --- | --- | --- |
| Android package | `com.tuneonus.onusfit` | `com.tuneonus.fitonus` |
| Play subscriptions | `fitonus_plus`, `fitonus_pro`, base plans `monthly`, `yearly` | the same ids, recreated in the new app |
| RevenueCat app | Play app for `com.tuneonus.onusfit` (+ the Test Store app) | a separate Play app for `com.tuneonus.fitonus` |
| Mobile build | EAS `internal-testing` (environment `preview`) with `EXPO_PUBLIC_REVENUECAT_STORE=play_store` | `production` profile, enabled only after the migration |
| Webhook | Sandbox only, development apps only → DEV backend | Production only, production app only → PROD backend |
| Backend | `SANDBOX`, `TEST_STORE,PLAY_STORE`, development app ids | `PRODUCTION`, `PLAY_STORE`, production app id (required) |

### Sandbox purchases never reach production

1. **RevenueCat webhook filters.** Each backend has its own webhook integration, filtered by environment and app.
2. **Backend configuration.** A deployment accepts `SANDBOX` or `PRODUCTION`, never both. A production server refuses to
   start with `SANDBOX`, `TEST_STORE`, or without `REVENUECAT_WEBHOOK_APP_IDS`. Anything that still arrives is
   acknowledged and ignored (`environment_not_accepted`, `store_not_accepted`, `app_not_accepted`).
3. **Separate databases.** Neon DEV and PROD do not share subscription rows.
4. **Mobile builds.** Play billing is on only when the build environment sets `EXPO_PUBLIC_REVENUECAT_STORE=play_store`.
   The `production` profile does not set it, so a public build of the development package never shows a purchase
   button. The Test Store key only works in development builds.

## Mobile: SDK key by build environment

`selectRevenueCatSetup` (`src/features/subscription/billing/billing-logic.ts`) picks the key once at startup:

| `EXPO_PUBLIC_REVENUECAT_STORE` | Key used | Builds |
| --- | --- | --- |
| unset or `test_store` | `EXPO_PUBLIC_REVENUECAT_TEST_STORE_API_KEY` (`test_…`) | development builds (`__DEV__`) only, any platform |
| `play_store` | `EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY` (`goog_…`) | Android only, any build type |
| `none` or anything else | none: billing off | all |

A missing key, or a key with the wrong prefix, turns billing off. The app then keeps the access-request flow. Play is
never chosen implicitly: a Google key alone does nothing. Both are public SDK keys, not secrets, but they stay out of
git like the other keys (`mobile/.env` locally, EAS environment variables for cloud builds).

Plan changes on Play: when a member with an active Play subscription buys another plan, the app passes
`StoreProductChangeInfo` so Play replaces the subscription instead of adding a second one. A higher tier, or the same
tier for a longer period, takes effect immediately with the unused time credited (`WITH_TIME_PRORATION`). A lower
tier or shorter period waits for the renewal date (`DEFERRED`). The plans screen currently offers upgrades only.
Access still comes only from the backend (`GET /subscriptions/me`).

## Step-by-step setup

Do these in order. Steps marked **(you)** are manual dashboard work. This change did not perform any of them.

### A. Google Play Console (development app `com.tuneonus.onusfit`)

1. **Payments profile.** *Setup → Payments profile*: a merchant account must be linked before paid products can be
   created. Use the existing developer account. Do not create a new app.
2. **Upload a billing-enabled build.** Play lets you create subscriptions only after a build that holds the
   `com.android.vending.BILLING` permission is uploaded. The RevenueCat SDK adds that permission.
   - Raise `expo.android.versionCode` in `mobile/app.json` above every version code already uploaded to this listing.
     The package, signing key and listing stay the same.
   - `eas build --profile internal-testing --platform android` (an AAB against the DEV API). Complete section D first
     so the build has billing on.
   - *Testing → Internal testing → Create new release*, upload the AAB, and roll it out to internal testers only.
3. **Create the subscriptions** (*Monetize with Play → Products → Subscriptions → Create subscription*). Product ids are
   permanent and cannot be reused, so type them exactly:

   | Product ID | Name | Base plan ID | Type | Billing period | Price (India) |
   | --- | --- | --- | --- | --- | --- |
   | `fitonus_plus` | FitOnus Plus | `monthly` | Auto-renewing | 1 month | ₹99 |
   | `fitonus_plus` | | `yearly` | Auto-renewing | 1 year | ₹999 |
   | `fitonus_pro` | FitOnus Pro | `monthly` | Auto-renewing | 1 month | ₹199 |
   | `fitonus_pro` | | `yearly` | Auto-renewing | 1 year | ₹1,999 |

   For each base plan: set the India price, let Play convert other countries (or remove them), turn on a grace period
   (for example 7 days) and account hold (Play's default), allow resubscribe, then **Activate**. Leave offers (free
   trials, introductory prices) out for now. The backend handles trials, but they have not been tested.
4. **License testers** (*Settings → License testing*). Add the testers' Google accounts and set the license response
   to `RESPOND_NORMALLY`. Their purchases use test cards, are not charged, and are reported as `SANDBOX`. Renewals are
   accelerated: 1 month = 5 minutes, 1 year = 30 minutes, and a test subscription renews up to 6 times.
5. **Internal testing testers** (*Testing → Internal testing → Testers*). Add the same accounts and open the opt-in link
   on each test device. Install FitOnus from Play with the tester account. A sideloaded APK cannot buy.
6. **Service account for RevenueCat.** RevenueCat needs it to validate purchases.
   - In the Google Cloud project linked to the Play developer account, enable the *Google Play Android Developer API*
     and the *Google Play Developer Reporting API*.
   - Create a service account and download a JSON key. Store it in a password manager, never in the repository.
   - In Play Console, *Users and permissions → Invite new users*: invite the service account email with app access to
     `com.tuneonus.onusfit` and these permissions: *View app information and download bulk reports*, *View financial
     data, orders and cancellation survey responses*, *Manage orders and subscriptions*.
   - Google can take up to 36 hours to accept new credentials. RevenueCat reports "Valid credentials" when ready.
7. **Real-time developer notifications.** After step B2, RevenueCat shows a Pub/Sub topic id. Paste it into *Monetize
   with Play → Monetization setup → Real-time developer notifications → Topic name*, save, and click *Send test
   notification*. RevenueCat should show it as received. These notifications are required for timely renewals,
   cancellations and `DEFERRED` plan changes.

### B. RevenueCat dashboard (FitOnus project)

1. **Add the Play app.** *Apps & providers → + New → Google Play Store*. Name it `FitOnus Android (DEV)` and set the
   package name to `com.tuneonus.onusfit`. Do not add `com.tuneonus.fitonus` yet.
2. **Credentials and notifications.** In that app, upload the service account JSON (A6). Under *Google developer
   notifications*, connect to Google and pick or create the Pub/Sub topic (then finish A7).
3. **Copy two identifiers.**
   - The app's **public SDK key** (`goog_…`) goes into `EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY` (section D).
   - The app's **App ID** (shown in the app's settings, also sent as `app_id` in webhook events) goes into the
     backend's `REVENUECAT_WEBHOOK_APP_IDS` (section C). Copy the Test Store app's App ID too.
4. **Import products.** *Product catalog → Products → Import* (Google Play). Import the four base-plan products:
   `fitonus_plus:monthly`, `fitonus_plus:yearly`, `fitonus_pro:monthly`, `fitonus_pro:yearly`. Do not use a bare
   `fitonus_plus` / `fitonus_pro` ("backwards compatible") product. The backend ignores those as
   `play_product_without_base_plan`.
5. **Entitlements.** Attach `fitonus_plus:monthly` and `fitonus_plus:yearly` to `plus`, and `fitonus_pro:monthly` and
   `fitonus_pro:yearly` to `pro`. The Test Store products stay attached.
6. **Offering `default`.** In each package, add the Play product next to the Test Store product:
   `plus_monthly` → `fitonus_plus:monthly`, `plus_yearly` → `fitonus_plus:yearly`, `pro_monthly` →
   `fitonus_pro:monthly`, `pro_yearly` → `fitonus_pro:yearly`. Package identifiers do not change, so the app needs no
   update.
7. **Restore behavior** stays *Keep with original App User ID* (Project settings → General).
8. **Webhook.** Edit the development webhook (*Integrations → Webhooks*): environment *Sandbox* only, apps *Test
   Store* and *FitOnus Android (DEV)* only. Keep its URL, Authorization value and signing secret. Do not add a
   production webhook until the production package exists.

### C. Backend (DEV only)

1. **Migration 0043** (`backend/migrations/0043_map_google_play_subscription_products.sql`) maps the four Play
   products and adds `app_id` to the webhook ledger. Review it and apply it to Neon DEV deliberately, after C01's 0042.
   Do not apply it to PROD. This change did not apply it anywhere shared.
2. **Environment** (Render DEV, or `backend/.env` for a local backend behind a tunnel):

   ```
   REVENUECAT_WEBHOOK_ENVIRONMENTS=SANDBOX
   REVENUECAT_WEBHOOK_STORES=TEST_STORE,PLAY_STORE
   REVENUECAT_WEBHOOK_APP_IDS=<Test Store App ID>,<FitOnus Android (DEV) App ID>
   ```

   `REVENUECAT_WEBHOOK_AUTHORIZATION` and `REVENUECAT_WEBHOOK_SIGNING_SECRET` stay as they are. Apply the migration
   before you add `PLAY_STORE`. Otherwise Play events are acknowledged as `unknown_product` and are not replayed.
3. In RevenueCat, use *Send test event*. The answer is `ignored / test_event`.

### D. Mobile build (EAS)

The `internal-testing` profile builds a store AAB with the EAS `preview` environment against the DEV API. Add two
variables to that environment. `eas.json` itself does not change.

```
eas env:create --environment preview --name EXPO_PUBLIC_REVENUECAT_STORE --value play_store --visibility plaintext
eas env:create --environment preview --name EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY --value goog_… --visibility plaintext
```

The existing `GOOGLE_SERVICES_JSON` file variable and the other variables stay. Do not set these two variables in the
`production` environment while the production migration is on hold. A production build then has billing off.

Then build and upload as in A2. For a local development client against Play, put the same two values in
`mobile/.env`. The installed app must still come from a Play testing track with the same package and signing key.
Otherwise Play reports the item as unavailable.

## Test plan (license tester, internal testing build)

| # | Action | Expected |
| --- | --- | --- |
| 1 | *Profile → Subscription → Change Plan → Plus monthly → Subscribe* | Play sheet with "Test card, always approves". The app shows "You're on Plus now." The ledger row has `store = PLAY_STORE`, `environment = SANDBOX`, the DEV `app_id`, `outcome = applied`. The billing record is ₹99 (`play_store`). |
| 2 | Wait 5 minutes | `RENEWAL` applied, expiry moves forward, a second payment record. |
| 3 | Upgrade to Pro | Play shows a replacement. The plan becomes Pro, and so does the AI allowance (`/subscriptions/me/ai-allowance`). |
| 4 | Play Store → Payments & subscriptions → cancel | `CANCELLATION`: auto-renew off, Pro until the period end, then `EXPIRATION` and the "plan has ended" notice. |
| 5 | Reinstall, sign in, *Restore Purchases* | Confirmed again without a new purchase. |
| 6 | A second FitOnus account on the same Google account restores | The purchase stays with the first member (`belongs_to_another_member` or the SDK's "different account" message). |
| 7 | Play Console → *Order management* → refund | `CANCELLATION` (refund): access revoked, refund record. |
| 8 | An administrator grant beside a Play purchase | The better plan applies. Each ends independently. |

If a purchase stays at "Purchase received…", look at `subscription_provider_webhook_events.outcome_reason`.
`app_not_accepted` means an App ID is missing from the backend list. `store_not_accepted` means `PLAY_STORE` is not
configured. `unknown_product` means migration 0043 is missing or a product id is mistyped.
`environment_not_accepted` means the purchase was real (not a license tester).

## Production later (`com.tuneonus.fitonus`)

Not done now. When the package migration resumes:

1. Create the new Play app and listing, upload a billing build, and recreate the same subscription and base plan ids
   (ids are per app, so migration 0043's mappings already cover them). Repeat the service account and notification
   steps for the new app.
2. Add a second RevenueCat Play app for `com.tuneonus.fitonus`, with its own `goog_` key and App ID. Attach its
   products to the same entitlements and packages.
3. Add a production webhook: *Production* only, production app only, pointing at the PROD backend.
4. PROD backend: apply 0040, 0041 and 0043 deliberately, then set `REVENUECAT_WEBHOOK_ENVIRONMENTS=PRODUCTION`,
   `REVENUECAT_WEBHOOK_STORES=PLAY_STORE` and `REVENUECAT_WEBHOOK_APP_IDS=<production App ID>`, with its own
   authorization value.
5. EAS `production` environment: `EXPO_PUBLIC_REVENUECAT_STORE=play_store` and the production `goog_` key.

## Not covered

- App Store products. iOS stays on the Test Store in development builds.
- Downgrades and period changes from the app UI. The logic exists, but the plans screen offers upgrades only.
- Introductory offers and free trials on Play base plans (supported by the webhook, untested).
- A device test. These steps and the code have not been run against a real Play Console or RevenueCat Play app.
