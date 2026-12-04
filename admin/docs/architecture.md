# Admin architecture

The admin application uses Next.js App Router and TypeScript. Its package manifest defines the framework version. Read `admin/AGENTS.md` before editing framework code.

| Location | Responsibility |
| --- | --- |
| `app/` | Routes, root layout, global styles, and application error boundary |
| `src/features/` | Feature-specific views, hooks, API calls, and types |
| `src/components/` | Shared layout, controls, and design components (`PasswordField` for password inputs, `TableSkeleton` for table loading states, `Modal` with entrance motion that honours reduced-motion) |
| `src/features/auth/` | Login, account settings, and authentication context |
| `src/features/media/` | Shared image upload field, thumbnail and file rules (used by notifications and exercises) |
| `src/lib/api-client.ts` | Backend URL, bearer token header, timeout, and response handling |
| `src/lib/token-storage.ts` | Browser token persistence adapter |
| `src/lib/error-normalizer.ts` | User-facing API error messages |
| `src/lib/initials.ts` | Avatar initials used by every person row, menu and modal; do not slice names inline |
| `src/context/ToastContext.tsx` | Shared toast notifications |
| `tests/` | Admin behavior and backend contract checks |

The API base is `NEXT_PUBLIC_API_URL`, defaulting to `http://localhost:3000/api/v1/admin`. The client sends a bearer token when present and includes credentials. Backend authentication and permission checks enforce access to admin routes. Update both API and UI contracts when changing payloads.

Feature routes cover the dashboard, users, subscriptions, workouts, nutrition, challenges, notifications, settings, and audit logs. Gemini configuration and usage views live in `src/features/settings/`; provider calls and secret handling belong to the backend.

Workouts (`src/features/workouts/`, route `/workouts`) manages the exercise library, curated routines, and the
**Muscles & equipment** tab. On that tab, `ExerciseTaxonomyPanel` adds, renames, reorders, activates, deactivates and
deletes the managed terms. The exercise editor and the library filters take their options from the same taxonomy
(`useExerciseTaxonomy`, `taxonomy-logic.ts`). The backend contract is in
[exercise taxonomy](../../backend/docs/exercise-taxonomy.md).

Subscriptions (`src/features/subscriptions/`, route `/subscriptions`) is the monetization console: members, plans and pricing, AI allowances, access requests, analytics, and history. It calls the admin subscription API (backend phase M04, see [subscriptions](../../backend/docs/subscriptions.md)) only through `api.ts`. `capabilities.ts` marks price editing, access requests and subscription analytics unavailable because they have no backend API; those actions render disabled with the reason shown beside them, and their data renders a "not available yet" state, never placeholder values. Member search reuses the users API, all-member AI usage and cost reuse the settings analytics, and history links to the audit log.

Use [setup](setup.md) for local commands and [backend architecture](../../backend/docs/architecture.md) for server boundaries. The source code is authoritative for route and session behavior.

The AI allowances tab edits daily, weekly and monthly policies, enforcement switches, feature weights and
warning thresholds through the audited subscription API. Switching enforcement off keeps consumption tracking;
the member usage date-range table defaults to this month and retains FitOnus consumption alongside separate
provider telemetry. DEV preset values and the pending migration are documented in
[subscriptions](../../backend/docs/subscriptions.md#dev-internal-testing-allowance-preparation).
