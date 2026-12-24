-- 003_expand_expertise_taxonomy.sql re-added three types that 002 already had, under new slugs:
-- CAT (cat-exam), Chemistry (chemistry-subject) and Physics (physics-subject). Every picker,
-- feed and suggestion list then showed two "CAT" entries, two "CAT — Quant" levels, and so on.
--
-- This folds each duplicate into the original type from 002. Levels move across with their ids
-- unchanged, so anything that stores a level id (doubts in doubt-service, embeddings in
-- matching-service) still points at a valid level. Only a level whose slug already exists under
-- the original type is dropped (CAT Quant and DILR); user_expertise rows pointing at it are
-- moved to the original level first.

CREATE TEMP TABLE duplicate_types ON COMMIT DROP AS
SELECT dup.id AS dup_type_id, keep.id AS keep_type_id
FROM (VALUES ('cat-exam', 'cat'), ('chemistry-subject', 'chemistry'), ('physics-subject', 'physics'))
  AS pairs(dup_slug, keep_slug)
JOIN expertise_types dup ON dup.slug = pairs.dup_slug
JOIN expertise_types keep ON keep.slug = pairs.keep_slug;

-- levels that clash with one the original type already has
CREATE TEMP TABLE clashing_levels ON COMMIT DROP AS
SELECT dl.id AS dup_level_id, kl.id AS keep_level_id, d.keep_type_id
FROM duplicate_types d
JOIN expertise_levels dl ON dl.expertise_type_id = d.dup_type_id
JOIN expertise_levels kl ON kl.expertise_type_id = d.keep_type_id AND kl.slug = dl.slug;

-- users who listed both copies of a clashing level keep just the original
DELETE FROM user_expertise ue
USING clashing_levels c
WHERE ue.expertise_level_id = c.dup_level_id
  AND EXISTS (
    SELECT 1 FROM user_expertise other
    WHERE other.user_id = ue.user_id AND other.expertise_level_id = c.keep_level_id
  );

UPDATE user_expertise ue
SET expertise_level_id = c.keep_level_id, expertise_type_id = c.keep_type_id
FROM clashing_levels c
WHERE ue.expertise_level_id = c.dup_level_id;

DELETE FROM expertise_levels WHERE id IN (SELECT dup_level_id FROM clashing_levels);

-- the remaining levels move to the original type, along with the user_expertise rows on them
UPDATE user_expertise ue
SET expertise_type_id = d.keep_type_id
FROM duplicate_types d
WHERE ue.expertise_type_id = d.dup_type_id;

UPDATE expertise_levels el
SET expertise_type_id = d.keep_type_id
FROM duplicate_types d
WHERE el.expertise_type_id = d.dup_type_id;

DELETE FROM expertise_types WHERE id IN (SELECT dup_type_id FROM duplicate_types);

-- one type per name within a category from now on
CREATE UNIQUE INDEX IF NOT EXISTS expertise_types_type_lower_name_key ON expertise_types (type, lower(name));
