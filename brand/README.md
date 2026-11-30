# Brand configuration

`brand.json` is the single source of truth for FitOnus brand metadata: the product and parent brand names, the
tagline, the Play Store title, the support email, the website, support, privacy, terms, account-deletion and
Play Store links, and the versions of the Terms and the health-data consent text (`legal.*`, `YYYY-MM-DD`). The
backend records which legal version a member accepted, so publish a new Terms text with a new `legal.termsVersion`
(see `backend/docs/consents.md`).

## How it reaches each app

Each app builds on its own (Vercel builds `admin/`, Render and Docker build `backend/` and `ai-backend/` with that
folder as the build context, and EAS builds `mobile/`), so no app reads this folder when it builds. Instead,
`sync.mjs` writes a generated copy into each app, and those copies are committed:

| App | Generated file | Use |
| --- | --- | --- |
| Mobile | `mobile/src/shared/constants/brand.ts`, plus `expo.name` in `mobile/app.json` | `BRAND.productName`, `BRAND.urls.*` |
| Admin | `admin/src/lib/brand.ts` | `import { BRAND } from '@/lib/brand'` |
| Node backend | `backend/src/config/brand.ts` | `BRAND.productName`, `BRAND.parentBrand` |
| Python AI backend | `ai-backend/src/onusfit_ai/shared/contracts/brand.py` | `PRODUCT_NAME`, `URLS_PRIVACY`, … |

Never edit a generated file by hand. CI (`.github/workflows/ci.yml`, job "Brand Configuration In Sync") runs
`node brand/sync.mjs --check` and fails if a copy differs from `brand.json`.

## Changing the product name or links

1. Edit `brand/brand.json`.
2. Run `node brand/sync.mjs` from the repository root. It needs Node.js only and no installed packages.
3. Search for the old name in sentences that are not yet built from `BRAND`, and in docs:
   `git grep -n "OldName" -- mobile/src admin backend/src ai-backend/src`. Mock data and the workout `source`
   value `'FitOnus'` are stored data values, not branding. Leave them unchanged unless you also migrate the
   stored data.
4. AI prompts take the name from `PRODUCT_NAME`. If the name changes, the prompt text changes too, so regenerate
   the prompt fixtures under `ai-backend/tests/fixtures/` and update each `PROMPT_VERSION`.
5. Run each app's checks (see the root `AGENTS.md`), then deploy every app. Each app keeps the old name until it
   is rebuilt.

## What the sync does not change

These values are outside `brand.json` on purpose. Changing one is a migration with outside steps, not a rename:

- **Registered identifiers:** Android package and iOS bundle ID `com.tuneonus.onusfit` (in `mobile/app.json`),
  Expo slug `onusfit`, deep-link scheme `fitonus`, and `google-services.json`. A new ID means a new Play listing
  and new Firebase, RevenueCat and EAS apps.
- **Internal names and keys:** Python package `onusfit_ai`, `ONUSFIT_AI_ENV`, the R2 key root `onusfit/` and
  its database CHECK constraints, the Redis prefix `onusfit:<env>`, the service-token issuer and audience
  (`onusfit-node-api`, `onusfit-ai-backend`), HKDF labels, and the log service name `onusfit-api`.
- **Runtime settings:** the support, legal and store values that the admin saves in `app_settings` override
  these defaults in the apps. Update the saved values in the admin Settings page.
- **Deployment environment variables:** for example the `EMAIL_FROM` sender name on Render.
- **Store listings:** `storeTitle` is the reference value for the Play Console listing, which is edited by hand.
