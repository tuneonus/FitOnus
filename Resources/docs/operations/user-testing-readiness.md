# FitOnus — User-testing readiness (Google Play Internal Testing on DEV)

> Read-only audit, 2026-11-29, branch `development` at `cdcf04c`. No code, configuration, database, Git or
> deployment changes were made. Findings are a dated snapshot: recheck an item in the source before fixing it.
> Replaces the internal-testing parts of [mobile-release-readiness.md](mobile-release-readiness.md) (2026-11-14);
> production-launch items there still apply.

## Verdict

**Not ready to invite testers today. Ready after Phase UT-1 (configuration, release and build steps, almost no code)
plus four small fixes in UT-2.** The application itself is in good shape: all automated checks pass, core flows use
real backend data, account deletion works, and the legal pages are live. One AI-backend architecture test fails on
an unpushed commit. The blockers are release consistency,
AI limits and spend, hosting tier, and producing a current signed build.

| Status | Count | Meaning |
| --- | --- | --- |
| Ready | 21 | Works in code and tests; needs only the device smoke test |
| Partial | 12 | Works, with a gap testers will notice |
| Broken | 2 | Wrong for this test as configured (versionCode, tester allowances) |
| Missing | 3 | Absent, needed for a useful test |
| Deferred | 6 | Intentionally off; hide or keep hidden |
| Unverified | 5 | Depends on Render configuration or a device; cannot be checked from the repository |

**Not verified here** (no access): Render service tiers and environment variables, Gemini billing tier and provider
spend cap, Google Play Console state (app record, App signing, testers, App content), EAS Android credentials, and
any real-device run of the current code.

## Release state

| Item | Finding | Status |
| --- | --- | --- |
| Unpushed commits | 5 on `development`: `900d5ea` brand config, `2275cf3` admin asset rename, `aa82bff` 0041 product mapping, `7bb7b43` M08-C Google Play billing, `cdcf04c` C01 exercise taxonomy. All earlier work (M06–M08-B, AI phases) **is** pushed. | Partial |
| Uncommitted | `Resources/docs/ai/AI_PRODUCTION_READINESS_ROADMAP.md`, its INDEX line, and `backend/package.json`/lockfile changing `pg` and `@types/pg` from exact `8.23.1` to `^8.23.1` (unexplained; revert or commit deliberately). | Partial |
| Neon DEV schema | 41 migrations applied (read-only check, branch `br-fragrant-morning-b35lwkjg`). **Pending on DEV: 0042 (exercise taxonomy), 0043 (Google Play product mapping).** PROD untouched (out of scope). | Partial |
| Deployed DEV API | `fitonus-api-dev.onrender.com`: `/health/live` and `/health/ready` 200; OpenAPI title "FitOnus API" (matches `origin/development` `59d972b`); 193 paths; RevenueCat webhook mounted (401 without auth); no taxonomy endpoints (C01 not deployed). | Ready |
| Latest EAS build | One Android build: 2026-11-14, profile `internal-testing`, commit `7a0fc68`, version 1.0.0 (versionCode 1). It predates the glass redesign, monetization, private photos and branding. **Not usable for this test.** | Missing |
| Version code | `mobile/app.json` `versionCode: 1` with `appVersionSource: local`. If the Nov 14 AAB was uploaded to Play, the next upload is rejected until versionCode is ≥ 2. | Broken |
| EAS environment `preview` | Has `GOOGLE_SERVICES_JSON` only. No RevenueCat variables, so billing is off in the AAB (expected, see Subscriptions). `production` environment is empty. | Ready |
| Native project | `mobile/android` is git-ignored, so EAS uses prebuild with remote credentials; the local debug-signing `build.gradle` is not used by EAS. | Ready |

## Findings by area

### Authentication and onboarding

| Feature | Status | Evidence / note |
| --- | --- | --- |
| Sign-up, login, lockout, logout, token refresh, SecureStore | Ready | Unchanged since the Nov 14 audit; covered by tests. No email verification is required by the backend. |
| Public registration on DEV | Unverified | Needs `AUTH_PUBLIC_REGISTRATION=true` on Render DEV (`backend/src/modules/auth/application/use-cases/register.ts:27`); otherwise testers cannot sign up. |
| Password reset | Unverified | Needs `EMAIL_PROVIDER=resend` and a key on Render DEV; otherwise the forgot-password screen gets 503. |
| Sign-up consent | Partial | Consent text "Terms & Privacy Policy" is not a link (`mobile/src/features/auth/screens/SignupScreen.tsx:154`); Welcome screen does link both. |
| Onboarding wizard | Ready | Saves to backend; device test pending. |

### Dashboard and navigation

| Feature | Status | Evidence / note |
| --- | --- | --- |
| Home, tab bar, back handling | Ready | Custom navigator in `mobile/src/app/AppShell.tsx`. |
| Activity tab | Partial | Steps come only from analytics; with wearables disabled there is no step source, so the tab is mostly empty and shows "Connect a wearable" (`mobile/src/features/activity/components/StepsByHour.tsx:71`) although no wearable can be connected. |
| Legacy Expo Router files | Partial | `mobile/src/app/(tabs)/**` and `(auth)/verify-email.tsx` are unused by AppShell but reachable by deep link (`fitonus://`); legacy Profile has no-op rows (`(tabs)/profile/index.tsx:94-96`). Low risk for testers. |

### Workout, nutrition and progress tracking

| Feature | Status | Evidence / note |
| --- | --- | --- |
| Workout plans, active workout, history, PRs, exercise library | Ready | Real API; tests pass. Mobile in `cdcf04c` reads the taxonomy endpoint, so build only after C01 is deployed. |
| Nutrition diary, food search, barcode, water, offline queue | Ready | — |
| Weight and measurements | Ready | Server-backed store; `weightMock.ts` supplies only labels to live screens. |
| Goals, progress analytics, reports | Ready | — |
| Progress photos and avatar (private R2) | Unverified | Code OK; earlier "storage not available" was missing `R2_PRIVATE_*` on Render DEV. Recheck the env vars. |
| Sleep, recovery | Deferred | Read-only screens with honest empty states; no data source without Health Connect. |

### AI features

| Feature | Status | Evidence / note |
| --- | --- | --- |
| AI Coach chat, history, memory | Ready | Python-served; allowance gate and upgrade sheet wired (`mobile/src/services/api-client.ts:169`). |
| Voice coach / transcription | Partial | `POST /coach/transcribe` has no daily quota, only the rate limiter (`backend/src/container.ts:435`). The chat that follows is metered. Temporary `.m4a` files are never deleted (`VoiceCoachScreen.tsx:205`). |
| Voice meal, meal photo | Ready | Metered (2 and 3 units). |
| Workout generator | Partial | Any AI error, including `AI_QUOTA_EXCEEDED` and a disabled feature, silently falls back to a catalog-assembled plan shown as a normal result (`mobile/src/features/workouts/services/workoutPlanGenerator.ts:119`). Testers will report "AI" plans that were not AI. Saving uses the real plans API. |
| Persistent AI disclaimer | Partial | Shown only when the model sets `medicalNote` (`AssistantMessage.tsx:242`). Privacy screen has a general line. |
| Python AI backend hosting | Unverified | On Render Free the service sleeps after 15 min and the first AI call fails (Node gives up at ~25 s) — `ai-backend/docs/render-deployment.md:29`. |

### AI usage limits and spending protection

| Item | Status | Evidence / note |
| --- | --- | --- |
| Daily abuse limits | Ready | DEV `ai.limits`: 50 total/day; chat 31, photo 10, voice meal 10, generator 10. |
| Weekly/monthly allowances | **Broken for testing** | DEV policies (set 2026-11-29 05:25 UTC): Free 5/week, 10/month; Plus 10/20; Pro 15/30. One workout generation costs 5 units, so a Free tester gets one generation **or** five chats per week. These look like end-to-end test values. |
| Kill switch | Ready | Admin `features.flags` turns each AI feature off (all on in DEV). |
| Provider spend cap | Missing | No hard cap with Google is evidenced (`backend/src/shared/ai/ai-usage.ts:33` says it is required). On Nov 14 the key was on the free tier (20 requests/day), which would fail a group test; a paid key without a cap is unbounded. |

### Profile, settings, notifications, account deletion

| Feature | Status | Evidence / note |
| --- | --- | --- |
| Profile, preferences, appearance, language | Ready | — |
| Account deletion (in app) | Ready | Password-confirmed; cascades; private media queued for deletion. |
| Account deletion (web) | Ready | `https://www.tuneonus.com/onusfit/delete-account` returns 200. |
| Push notifications | Unverified | Code complete; inbox now handles `subscription` and `ai_usage`. FCM env on Render DEV and a real device were never tested. |
| Support contact (remote) | Partial | DEV `app.support` holds dummy values (`verified-dev@fitonus.com`, `+1 (800) FIT-DEV1`), shown in the maintenance modal. Static links use `brand/brand.json` (correct). |
| Data export | Deferred | Toast "planned for a future compliance release" (`PrivacyScreen.tsx:138`). Acceptable for internal testing. |
| Health Connect row | Deferred | Visible in Profile and Settings with "Not connected"; connect only shows a toast. |
| Wear OS / Apple Watch | Deferred | Hidden by `WEARABLES_ENABLED = false`. |

### Privacy and security

| Item | Status | Evidence / note |
| --- | --- | --- |
| Privacy policy, terms, support, deletion pages | Ready | All `brand.json` URLs return 200 (a nonexistent path returns 404, so these are real pages). |
| Policy content | Partial | Policy (v1.0, 14 Nov 2026) is titled "OnusFit" and does not mention subscriptions, RevenueCat or Google Play billing, or profile pictures. Fine for this test with billing off; update before billing or production. |
| Secrets, token storage, tenant isolation | Ready | Unchanged since Nov 14. |
| Crash visibility | Missing | No error boundary in the mobile app and no crash reporting (`mobile/src/utils/logger.ts:11`); a render error closes the app and leaves only Play vitals. |
| Foreground-service permissions | Partial | `FOREGROUND_SERVICE` and `FOREGROUND_SERVICE_MEDIA_PLAYBACK` in `app.json` are unused (no background audio), but Play Console asks for a foreground-service declaration with video before any release. |

### Subscriptions

| Item | Status | Evidence / note |
| --- | --- | --- |
| RevenueCat Test Store | Deferred | Development builds only by design (`mobile/src/features/subscription/billing/revenuecat-client.ts:24`); the internal-testing AAB is a release build, so purchases are off. Testers see plans plus access requests. |
| Google Play billing (M08-C) | Deferred | Unpushed; 0043 unapplied; needs Play products. Keep off for this test. |
| Complimentary access (admin) | Ready | Admin `/subscriptions` console and audited API deployed; DEV history shows grant/revoke use. Admin runs locally against the DEV API (no hosted admin). |
| Access requests | Ready | Server decides availability (`PlansScreen.tsx:144`). |

## Genuine blockers

| # | Blocker | Why it blocks | Remedy (reuse existing) |
| --- | --- | --- | --- |
| B1 | No current build; versionCode 1 | The only AAB is from `7a0fc68`; reusing versionCode 1 fails upload if Nov 14 was uploaded | Bump `versionCode`, build `internal-testing` after B2 |
| B2 | Code, DEV schema and DEV API out of step | Mobile at `cdcf04c` calls taxonomy endpoints the DEV API lacks; 0042/0043 unapplied; the AI backend architecture test fails on unpushed `900d5ea` | Fix the brand-import boundary violations, back up DEV, apply 0042–0043, push, let Render redeploy, re-probe |
| B3 | Tester AI allowance | Free 5 units/week ends a session in minutes | Set tester-appropriate DEV policies in admin, or grant complimentary Plus/Pro to each tester |
| B4 | Provider spend and quota | Free tier fails a group test; paid without a cap is unbounded | Paid Gemini key with a budget alert and quota cap; keep the admin kill switch ready |
| B5 | Render tiers and env (unverified) | Sleeping AI service fails first calls; missing registration, R2 or FCM vars break features | Confirm paid or always-on AI service; confirm `AUTH_PUBLIC_REGISTRATION`, `EMAIL_PROVIDER`, `R2_PRIVATE_*`, FCM |
| B6 | Play Console setup (unverified) | Upload needs app record, Play App Signing, testers, privacy URL, permission declarations | Complete Console setup; remove unused foreground-service permissions or declare them |

## Hide or disable for the test

Reuse the existing `WEARABLES_ENABLED` flag and admin feature flags; no new mechanism.

1. Health Connect rows (Profile, Settings) — gate with `WEARABLES_ENABLED`.
2. Activity "Connect a wearable" copy — replace with neutral empty text.
3. Sleep and recovery entry points — hide while they have no data source.
4. Data-export row — hide, or keep the honest toast.
5. Leave billing off (no RevenueCat variables in `preview`); use complimentary grants.
6. Keep streaming, semantic cache, checkpointing and Redis off (current defaults).

## Optional enhancements (not blockers)

Link the sign-up consent text; persistent one-line AI disclaimer on Coach and Voice Coach; delete temporary voice
files; daily quota on transcription; root error boundary; crash reporting; remove legacy `(tabs)` route files; update
the privacy policy for billing and the FitOnus name; replace DEV `app.support` dummy values; clean lint warnings
(mobile 18, admin 7).

## Remediation roadmap

| Phase | Scope | Code? |
| --- | --- | --- |
| **UT-1 Release alignment** (blocks) | Fix the 7 `shared.config.brand` boundary violations; decide on the `pg` range change; preflight + back up DEV, apply 0042–0043; push `development` and confirm CI; verify Render DEV redeploy; verify Render tiers and env (B5); set Gemini billing cap (B4); set tester allowances or plan grants (B3); fix `app.support` | One small fix, rest config |
| **UT-2 Tester-facing fixes** | Generator: surface quota/disabled errors instead of silent fallback; hide items in the list above; root error boundary; remove unused foreground-service permissions; bump versionCode | Small |
| **UT-3 Build and distribute** | EAS `internal-testing` AAB; verify signer; Play Console App content (privacy URL, data safety draft, permissions); upload to Internal Testing; device smoke test of every area above on DEV | No |
| **UT-4 During the test** | Watch Render logs (`ai.call.failed`), AI usage and spend daily; collect feedback; apply optional enhancements as needed | As needed |
| Later | Production backend, PROD migrations, Google Play billing (M08-C), policy update, store listing assets | — |

## Verification run (2026-11-29)

| Component | Result |
| --- | --- |
| Backend | typecheck 0 errors; lint 0 errors; tests 3371/3371 (218 files) |
| Mobile | typecheck 0 errors; lint 0 errors, 18 warnings; tests 965/965 |
| Admin | `tsc --noEmit` 0 errors; lint 0 errors, 7 warnings; tests 329/329 |
| AI backend | ruff clean; mypy clean (201 files); pytest 1508 passed, 22 skipped, **1 failed**: `tests/test_architecture.py::test_the_source_tree_obeys_every_boundary_rule` — 7 violations such as `features/coach/application/parsing.py:11 application may not import shared.config.brand`, introduced by unpushed `900d5ea`. CI (`.github/workflows/ai-backend.yml`) will fail when it is pushed. |
| Builds | Not run (read-only audit) |
| Live probes | DEV health, OpenAPI and route presence; five public legal URLs; read-only DEV schema/settings query |
