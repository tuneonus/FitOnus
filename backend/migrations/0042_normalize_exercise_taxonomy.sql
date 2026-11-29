-- Migration 0042: exercise taxonomy lookup tables (Content Management C01).
--
-- Muscle groups and equipment become managed vocabularies instead of free text typed on every exercise:
--   * muscle_groups, equipment          one row per term: stable slug (used by filters and clients), editable display
--                                       name, sort order, and an active flag (inactive = kept on existing exercises,
--                                       no longer offered for new assignments or member filters).
--   * exercise_muscle_groups            which muscle groups an exercise trains, each 'primary' or 'secondary', in
--                                       order. One role per muscle per exercise (the primary role wins on overlap).
--   * exercises.equipment_id            the equipment term of the exercise.
--
-- Additive and backward compatible (expand step only): nothing is dropped or renamed. exercises.primary_muscles,
-- secondary_muscles and equipment stay, unchanged, as a denormalized copy of the display names. The application
-- keeps that copy in sync on every write (and on a term rename), so code deployed before this migration, the AI
-- tools that read names, and a rollback all keep working. The lookup rows are the source of truth for filtering and
-- management; readers fall back to the text copy for an exercise that has no link rows yet (written by older code).
--
-- Data migration: every distinct non-blank muscle and equipment value already stored on exercises (soft-deleted
-- ones included) becomes a term, matched case-insensitively and by slug against a starter vocabulary, and every
-- exercise is linked to its terms. No exercise row value is modified, so no data is lost: the text columns still
-- hold exactly what they held before. Values that differ only by case or punctuation ("Chest", "chest") share one
-- term; the most frequent spelling becomes its display name.
--
-- sync_exercise_taxonomy_from_legacy(ids) is the same backfill as a function, so the seed script (which writes the
-- text columns directly) links its exercises the same way.

-- ---------------------------------------------------------------------------------------------------------------
-- Slug rule (mirrored by slugifyTaxonomyName in src/modules/workouts/domain/exercise-taxonomy.ts)
-- ---------------------------------------------------------------------------------------------------------------
-- Lower-case ASCII letters and digits joined by single hyphens, at most 60 characters. A name with no ASCII letter or
-- digit at all gets a stable hash-based slug, so no value is ever dropped for having an unusable slug.
CREATE FUNCTION exercise_taxonomy_slug(p_name text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
           WHEN s = '' THEN 'term-' || substr(md5(lower(btrim(p_name))), 1, 8)
           ELSE s
         END
  FROM (
    SELECT btrim(left(btrim(regexp_replace(lower(btrim(p_name)), '[^a-z0-9]+', '-', 'g'), '-'), 60), '-') AS s
  ) AS normalized
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- Lookup tables
-- ---------------------------------------------------------------------------------------------------------------
CREATE TABLE muscle_groups (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  slug       varchar(60) NOT NULL,
  -- 120 leaves room for any legacy value; the admin API accepts at most 60 characters for new names.
  name       varchar(120) NOT NULL,
  sort_order integer     NOT NULL DEFAULT 0,
  is_active  boolean     NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT muscle_groups_slug_key UNIQUE (slug),
  CONSTRAINT muscle_groups_slug_valid CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT muscle_groups_name_valid CHECK (name = btrim(name) AND char_length(name) >= 1)
);
CREATE UNIQUE INDEX muscle_groups_name_lower_key ON muscle_groups (lower(name));

CREATE TABLE equipment (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  slug       varchar(60) NOT NULL,
  -- exercises.equipment (the display copy) is varchar(50), so a name can never be longer.
  name       varchar(50) NOT NULL,
  sort_order integer     NOT NULL DEFAULT 0,
  is_active  boolean     NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT equipment_slug_key UNIQUE (slug),
  CONSTRAINT equipment_slug_valid CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT equipment_name_valid CHECK (name = btrim(name) AND char_length(name) >= 1)
);
CREATE UNIQUE INDEX equipment_name_lower_key ON equipment (lower(name));

-- Terms are never hard-deleted while an exercise (even a soft-deleted one) refers to them: RESTRICT, so removing a
-- term in use is a conflict the admin sees, not a silent loss of the exercise's muscles.
CREATE TABLE exercise_muscle_groups (
  exercise_id     uuid        NOT NULL REFERENCES exercises (id) ON DELETE CASCADE,
  muscle_group_id uuid        NOT NULL REFERENCES muscle_groups (id) ON DELETE RESTRICT,
  role            varchar(10) NOT NULL CHECK (role IN ('primary', 'secondary')),
  sort_order      integer     NOT NULL DEFAULT 0,
  PRIMARY KEY (exercise_id, muscle_group_id)
);
CREATE INDEX idx_exercise_muscle_groups_muscle ON exercise_muscle_groups (muscle_group_id, role);

-- Nullable: an exercise written by code that predates this migration has no equipment_id until it is next saved
-- (readers then use the text copy). A metadata-only change: no table rewrite.
ALTER TABLE exercises
  ADD COLUMN equipment_id uuid REFERENCES equipment (id) ON DELETE RESTRICT;
CREATE INDEX idx_exercises_equipment_id ON exercises (equipment_id) WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------------------------------------------------------
-- Starter vocabulary (covers the seeded library; admins add, rename, reorder and deactivate terms afterwards)
-- ---------------------------------------------------------------------------------------------------------------
INSERT INTO muscle_groups (slug, name, sort_order) VALUES
  ('chest', 'Chest', 10),
  ('back', 'Back', 20),
  ('lats', 'Lats', 30),
  ('traps', 'Traps', 40),
  ('lower-back', 'Lower back', 50),
  ('shoulders', 'Shoulders', 60),
  ('front-delts', 'Front delts', 70),
  ('side-delts', 'Side delts', 80),
  ('rear-delts', 'Rear delts', 90),
  ('arms', 'Arms', 100),
  ('biceps', 'Biceps', 110),
  ('triceps', 'Triceps', 120),
  ('forearms', 'Forearms', 130),
  ('core', 'Core', 140),
  ('abs', 'Abs', 150),
  ('obliques', 'Obliques', 160),
  ('legs', 'Legs', 170),
  ('glutes', 'Glutes', 180),
  ('quads', 'Quads', 190),
  ('hamstrings', 'Hamstrings', 200),
  ('calves', 'Calves', 210),
  ('adductors', 'Adductors', 220),
  ('hip-flexors', 'Hip flexors', 230),
  ('full-body', 'Full body', 240);

INSERT INTO equipment (slug, name, sort_order) VALUES
  ('bodyweight', 'Bodyweight', 10),
  ('barbell', 'Barbell', 20),
  ('dumbbell', 'Dumbbell', 30),
  ('kettlebell', 'Kettlebell', 40),
  ('cable', 'Cable', 50),
  ('machine', 'Machine', 60),
  ('smith-machine', 'Smith machine', 70),
  ('ez-bar', 'EZ bar', 80),
  ('resistance-band', 'Resistance band', 90),
  ('pull-up-bar', 'Pull-up bar', 100),
  ('bench', 'Bench', 110),
  ('medicine-ball', 'Medicine ball', 120);

-- ---------------------------------------------------------------------------------------------------------------
-- Backfill from the text columns
-- ---------------------------------------------------------------------------------------------------------------
-- p_exercise_ids NULL = every exercise. For listed exercises the existing links are replaced (the seed re-writes the
-- text of its exercises and calls this to match). Unknown values become new terms (sorted after the starter set), so
-- nothing already stored is ever left unlinked. A term is matched by slug or by case-insensitive name, so a renamed
-- term still matches its old slug.
CREATE FUNCTION sync_exercise_taxonomy_from_legacy(p_exercise_ids uuid[] DEFAULT NULL) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO muscle_groups (slug, name, sort_order)
  SELECT DISTINCT ON (t.slug) t.slug, t.name, 1000
  FROM (
    SELECT exercise_taxonomy_slug(m) AS slug, btrim(m) AS name, count(*) AS uses
    FROM exercises e
    CROSS JOIN LATERAL unnest(COALESCE(e.primary_muscles, '{}') || COALESCE(e.secondary_muscles, '{}')) AS m
    WHERE (p_exercise_ids IS NULL OR e.id = ANY (p_exercise_ids)) AND btrim(m) <> ''
    GROUP BY 1, 2
  ) AS t
  WHERE NOT EXISTS (
    SELECT 1 FROM muscle_groups g WHERE g.slug = t.slug OR lower(g.name) = lower(t.name)
  )
  ORDER BY t.slug, t.uses DESC, t.name
  ON CONFLICT DO NOTHING;

  INSERT INTO equipment (slug, name, sort_order)
  SELECT DISTINCT ON (t.slug) t.slug, t.name, 1000
  FROM (
    SELECT exercise_taxonomy_slug(e.equipment) AS slug, btrim(e.equipment) AS name, count(*) AS uses
    FROM exercises e
    WHERE (p_exercise_ids IS NULL OR e.id = ANY (p_exercise_ids)) AND btrim(e.equipment) <> ''
    GROUP BY 1, 2
  ) AS t
  WHERE NOT EXISTS (
    SELECT 1 FROM equipment q WHERE q.slug = t.slug OR lower(q.name) = lower(t.name)
  )
  ORDER BY t.slug, t.uses DESC, t.name
  ON CONFLICT DO NOTHING;

  UPDATE exercises e
  SET equipment_id = (
    SELECT q.id FROM equipment q
    WHERE q.slug = exercise_taxonomy_slug(e.equipment) OR lower(q.name) = lower(btrim(e.equipment))
    -- An exact name match beats a slug match.
    ORDER BY (lower(q.name) = lower(btrim(e.equipment))) DESC, q.slug
    LIMIT 1
  )
  WHERE (p_exercise_ids IS NULL OR e.id = ANY (p_exercise_ids)) AND btrim(e.equipment) <> '';

  IF p_exercise_ids IS NOT NULL THEN
    DELETE FROM exercise_muscle_groups WHERE exercise_id = ANY (p_exercise_ids);
  END IF;

  -- One row per (exercise, muscle group): the primary role and the earliest position win.
  INSERT INTO exercise_muscle_groups (exercise_id, muscle_group_id, role, sort_order)
  SELECT DISTINCT ON (src.exercise_id, g.id) src.exercise_id, g.id, src.role, src.position
  FROM (
    SELECT e.id AS exercise_id, m.value, 'primary' AS role, 0 AS role_rank, m.ord::integer - 1 AS position
    FROM exercises e
    CROSS JOIN LATERAL unnest(COALESCE(e.primary_muscles, '{}')) WITH ORDINALITY AS m (value, ord)
    WHERE p_exercise_ids IS NULL OR e.id = ANY (p_exercise_ids)
    UNION ALL
    SELECT e.id, m.value, 'secondary', 1, m.ord::integer - 1
    FROM exercises e
    CROSS JOIN LATERAL unnest(COALESCE(e.secondary_muscles, '{}')) WITH ORDINALITY AS m (value, ord)
    WHERE p_exercise_ids IS NULL OR e.id = ANY (p_exercise_ids)
  ) AS src
  CROSS JOIN LATERAL (
    SELECT g.id FROM muscle_groups g
    WHERE g.slug = exercise_taxonomy_slug(src.value) OR lower(g.name) = lower(btrim(src.value))
    ORDER BY (lower(g.name) = lower(btrim(src.value))) DESC, g.slug
    LIMIT 1
  ) AS g
  WHERE btrim(src.value) <> ''
  ORDER BY src.exercise_id, g.id, src.role_rank, src.position
  ON CONFLICT (exercise_id, muscle_group_id) DO NOTHING;
END;
$$;

SELECT sync_exercise_taxonomy_from_legacy(NULL);
