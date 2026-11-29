# Exercise taxonomy (muscle groups and equipment)

Content Management phase C01, migration `0042`. Muscle groups and equipment are managed vocabularies instead of free
text typed on each exercise. Admins maintain them; exercises reference them; members and admins filter by them.

## Data model

| Table / column                  | Contents                                                                                                   |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `muscle_groups`, `equipment`    | One row per term: `slug` (unique, fixed at creation), `name` (unique ignoring case), `sort_order`, `is_active` |
| `exercise_muscle_groups`        | `(exercise_id, muscle_group_id)` primary key, `role` (`primary` or `secondary`), `sort_order` within the role |
| `exercises.equipment_id`        | Nullable foreign key to `equipment`                                                                        |
| `exercises.primary_muscles`, `secondary_muscles`, `equipment` | Unchanged columns, now a **display copy** of the term names                    |

- A muscle has one role per exercise. The primary role wins when old data listed a muscle in both.
- Terms are never hard-deleted while any exercise refers to them, including a soft-deleted one (`ON DELETE RESTRICT`).
  Use **deactivate** instead: an inactive term stays on its exercises, is hidden from member filters, and cannot be
  newly assigned.
- Slugs use one rule in SQL (`exercise_taxonomy_slug`) and TypeScript (`slugifyTaxonomyName`): lower-case ASCII letters
  and digits joined by hyphens, at most 60 characters. A name with no usable character gets `term-<8 hex>`. A test
  checks that the two produce the same slugs.

### Source of truth and the text copy

Link rows and `equipment_id` are the source of truth. Reads join them, so a renamed term shows its new name everywhere.
The application keeps the text columns in sync in the same transaction:

- Saving an exercise writes the canonical names into the text columns.
- Renaming a term rewrites the text columns on every exercise that uses it. `updated_at` does not change, because the
  exercise itself was not edited.

The copy lets code deployed before `0042`, rollbacks, and anything that reads names keep working. An exercise without
link rows reads and filters on its text columns. This happens when older code writes the row directly. The next
admin save links it.

## Migration and backfill

`0042` only adds things (expand step). It creates the tables and a starter vocabulary: 24 muscle groups and 12
equipment terms that cover the seeded library. It then runs `sync_exercise_taxonomy_from_legacy(NULL)`:

1. Every distinct non-blank muscle and equipment value on any exercise, soft-deleted ones included, becomes a term
   unless a term already matches it by slug or case-insensitive name. New terms get `sort_order` 1000, after the
   starter list. Spellings that share a slug (`"Lower back"`, `"lower-back"`) share one term, and the most frequent
   spelling becomes its name.
2. Every exercise gets its `equipment_id` and link rows, keeping the order of its arrays.

No exercise value is modified. Blank entries are skipped, and they stay in the text columns.
`tests/integration/database/exercise-taxonomy-migration.test.ts` checks this on a 0041 database with messy data.

Before applying the migration to a shared database, you can preview what it will create (read-only):

```sql
SELECT DISTINCT btrim(m) FROM exercises, unnest(primary_muscles || secondary_muscles) m WHERE btrim(m) <> '' ORDER BY 1;
SELECT DISTINCT btrim(equipment) FROM exercises ORDER BY 1;
```

The seed script (`scripts/seed-exercises.ts`) writes the text columns and then calls
`sync_exercise_taxonomy_from_legacy(<seeded ids>)`. That rebuilds the links for those exercises only.

**Deploy order.** Apply `0042` before deploying code that uses it, or after: either order is safe.
`ExerciseTaxonomySchema` checks whether the tables exist until they do. Until then, the library, filters, logging and
AI tools behave exactly as before. Exercise saves store names as given. The taxonomy endpoints return empty lists to
members and `503 SERVICE_UNAVAILABLE` to management calls.

## API

Exercise responses keep every field they had. `primaryMuscles`, `secondaryMuscles` and `equipment` hold names, so
older clients and the AI tools (`search_exercises` and `get_exercise_details` return names) are unaffected. Responses
add these fields:

| Field          | Type                                         | Notes                                     |
| -------------- | -------------------------------------------- | ----------------------------------------- |
| `muscleGroups` | `{ id, slug, name, role }[]`, primary first  | `[]` for an exercise without link rows    |
| `equipmentId`  | uuid or null                                 |                                           |
| `equipmentSlug`| string or null                               |                                           |

**Filters** (`GET /api/v1/workouts/exercises`, `GET /api/v1/admin/workouts/exercises`):

- `muscle`: a slug or name in any case. Matches either role unless `muscleRole=primary|secondary` is set.
- `equipment`: a slug or name in any case.

The member app filters by slug with `muscleRole=primary`.

**Admin exercise writes** keep the same body: names, or slugs, in `primaryMuscles`, `secondaryMuscles` and `equipment`.
The server resolves them to terms and stores the canonical names. It refuses:

| Problem                                                    | Status | Code                     |
| ---------------------------------------------------------- | ------ | ------------------------ |
| A value that matches no term                               | 422    | `TAXONOMY_TERM_UNKNOWN`  |
| An inactive term the exercise does not already have        | 422    | `TAXONOMY_TERM_INACTIVE` |
| The same muscle as primary and secondary, or no primary    | 400    | `VALIDATION_FAILED`      |

An update resolves only the parts it sends. Changing the equipment never re-checks the muscles, and the other way
round.

**Taxonomy endpoints**

| Method | Path                                         | Access              | Notes                                                                         |
| ------ | -------------------------------------------- | ------------------- | ----------------------------------------------------------------------------- |
| GET    | `/api/v1/workouts/exercises/taxonomy`        | authenticated       | Active terms, in order, with `exerciseCount` (live exercises)                 |
| GET    | `/api/v1/admin/workouts/taxonomy`            | `admin:access`      | Every term, including inactive ones                                           |
| POST   | `/api/v1/admin/workouts/taxonomy/:kind`      | `admin:access`      | `{ name, sortOrder? }`; slug derived; 409 `TAXONOMY_TERM_EXISTS`              |
| PUT    | `/api/v1/admin/workouts/taxonomy/:kind/:id`  | `admin:access`      | `{ name?, sortOrder?, isActive? }`; a rename updates exercises; 409 on a duplicate name |
| DELETE | `/api/v1/admin/workouts/taxonomy/:kind/:id`  | `admin:access`      | 409 `TAXONOMY_TERM_IN_USE` if any exercise, even a deleted one, uses the term |

`:kind` is `muscle-groups` or `equipment`. Management actions are written to `admin_audit_logs` as
`workout.taxonomy.create`, `workout.taxonomy.update` and `workout.taxonomy.delete`.

## Clients

- **Admin** (`admin/src/features/workouts/`): the Workouts page has a **Muscles & equipment** tab
  (`ExerciseTaxonomyPanel`). On it, admins add, rename, reorder, activate, deactivate and delete terms. The exercise
  editor picks primary and secondary muscles as toggle chips, where choosing a muscle in one role removes it from the
  other, and picks equipment from a list. Both come from the taxonomy (`taxonomy-logic.ts`). The library filters list
  the terms by slug and include a muscle-role filter.
- **Mobile** (`mobile/src/features/workouts/`): the exercise library builds its chips from
  `GET /workouts/exercises/taxonomy`, showing only terms some exercise uses. It filters on the server (`muscle` with
  `muscleRole=primary`, and `equipment`, both by slug). When the server cannot be reached, it applies the same rule to
  the saved catalog. `toExercise` maps the API's `primaryMuscles`. The previous mapping read a field the API never sent.

## Not in C01

- Member profile equipment (`available_equipment`, onboarding choices such as "Dumbbells") is still free text and is
  not linked to this vocabulary.
- There is no merge of two terms. To merge, reassign the exercises, then deactivate or delete the old term.
- The "contract" step, dropping the text columns, waits until no deployed code reads them.
