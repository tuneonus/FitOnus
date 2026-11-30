# Onboarding, age eligibility and consents

Members finish a three-screen onboarding in the mobile app and add the rest of their profile later. This guide
covers what the backend requires at each point, how age eligibility works, and how consent is recorded.

## Onboarding

| Screen | Step id | Fields | Required |
| --- | --- | --- | --- |
| About you | `about` | `name`, `sex`, `dob` (YYYY-MM-DD) | Name and date of birth |
| Body & goal | `bodyGoal` | `heightCm`, `weightKg`, `goal` | All three |
| Training | `training` | `experience`, `place`, `daysPerWeek` | No. The member can skip this screen. |

- `POST /api/v1/profile/onboarding/step` saves one screen. The `data` object is validated with the same bounds as
  `PATCH /profile/me` and the `user_profiles` CHECK constraints, so a bad value returns 400 instead of a database
  error. Unknown keys are dropped, and the 15 legacy step ids still work, so older app builds keep working.
- `POST /api/v1/profile/onboarding/complete` requires date of birth, height, weight and goal. It saves the daily
  calorie and protein targets. The calculation never assumes an age: without a date of birth there are no
  calculated targets, and completion returns 400 with `details.missing`.
- If Training was skipped, the number of training days is unknown, so the calculator uses its sedentary
  multiplier. This gives a conservative target. After onboarding, a `PATCH /profile/me` that changes date of
  birth, height, weight, sex, goal or training days recalculates the saved targets. Members cannot enter their own
  targets, so saved targets always come from the profile.
- The app resumes onboarding from the data already in the profile, not from the saved step id. A member who
  stopped partway through the old 15-step flow lands on the first screen that still needs an answer. Members who
  already completed onboarding are not affected.

## Age eligibility

`MEMBER_MIN_AGE` sets the minimum age in whole years. The default is 18, the DEV and internal-testing policy.
Production refuses to start unless the variable is set explicitly. Values below 13 are rejected because the
`user_profiles_dob_valid` CHECK already enforces 13.

Every path that stores a date of birth checks it: the onboarding step, `PATCH /profile/me`, and onboarding
completion. The completion check catches members who saved their date of birth before this policy existed. A
date of birth is rejected as follows:

- Not a real calendar date, before 1920-01-01, or in the future: 400 `VALIDATION_FAILED`.
- Younger than the policy allows: 422 `AGE_NOT_ELIGIBLE`, with `details.minimumAge`. The app shows the message.

Members who completed onboarding before the policy existed are not checked again.

## Consents (`member_consents`, migration 0044)

Each consent is versioned and stored separately:

| Consent | Where it is recorded | Version source |
| --- | --- | --- |
| Terms of Service and Privacy Policy | `POST /auth/register` (`acceptedTermsVersion`, required), or `POST /profile/consents` `{ type: 'terms', version }` | `brand/brand.json` `legal.termsVersion` |
| Health data (Health Connect, Apple Health, wearables) | `POST /profile/consents` `{ type: 'health_data', version, granted }` | `legal.healthDataConsentVersion` |
| AI Coach memory | Not in this table: `user_settings.privacy_coach_sharing` and `coach_memories` (migration 0033) | n/a |

- Rows are append-only. The newest row of each type is the member's current decision. A Terms row is always an
  acceptance, which a CHECK constraint enforces.
- Registration with any version other than the current one returns 409 `TERMS_VERSION_MISMATCH` and creates no
  account. The account, its Terms acceptance and its session are created in one transaction.
- `GET /profile/consents` returns whether the member has accepted the current Terms version (`terms.upToDate`)
  and whether health-data consent is granted for the current version (`healthData.granted`).
- Turning on `healthConnectEnabled` or `smartwatchConnected`, through settings or through the legacy onboarding
  fields `healthAllowed` and `deviceConnected`, requires granted health-data consent. Otherwise the request returns
  403 `HEALTH_CONSENT_REQUIRED`. Turning either off never requires consent. Withdrawing health-data consent turns
  both off in the same transaction.
- Members who registered before migration 0044 have no Terms row. Their acceptance is unknown, not assumed. Nothing
  blocks them; the app can ask them through `POST /profile/consents`.

To publish a new Terms text, set a new `legal.termsVersion` in `brand/brand.json`, run `node brand/sync.mjs`, and
deploy the backend and mobile app together. Registrations from older app builds then return 409 until members
update the app.
