-- =============================================================================
-- remove-duplicate-thematic-areas.sql
--
-- Removes the copies that a second run of seed-questions.sql adds.
--
-- Why duplicates appear: thematic_areas and questions have no unique key on
-- (assessment_type_id, name) or (thematic_area_id, question_text), and the seed's
-- ON CONFLICT DO NOTHING only matches primary keys. So every re-run inserts the
-- areas again, and the question insert (which matches areas by name) also copies
-- the questions into the OLD area.
--
-- What it does, in ONE transaction:
--   1. Thematic areas with the same name in the same assessment type:
--      keeps the copy that has assessment data (or the lowest id if none has),
--      deletes the other copies. Their questions go with them (ON DELETE CASCADE).
--   2. Questions with the same text in the same thematic area:
--      keeps the copy that has responses (or the lowest id), deletes the others.
--   Safety: if a copy that would be deleted has assessment responses or area
--   scores, the script stops with an error and nothing is deleted.
--
-- Run it on the server (take a backup first):
--   pg_dump -U postgres -Fc fpscore > /tmp/fpscore-backup.dump
--   psql -U postgres -d fpscore -v ON_ERROR_STOP=1 -f remove-duplicate-thematic-areas.sql
--
-- The script stops with the transaction still OPEN and prints a preview.
-- Then finish it, either:
--   COMMIT;      -- saves the changes
--   ROLLBACK;    -- changes nothing
-- (or pass it as the second argument: -c "COMMIT" / -c "ROLLBACK")
-- =============================================================================

BEGIN;

-- Counts before, so you can compare afterwards
SELECT (SELECT count(*) FROM thematic_areas)        AS thematic_areas_before,
       (SELECT count(*) FROM questions)             AS questions_before,
       (SELECT count(*) FROM assessments)           AS assessments,
       (SELECT count(*) FROM assessment_responses)  AS responses_before,
       (SELECT count(*) FROM thematic_area_scores)  AS area_scores_before;

-- -----------------------------------------------------------------------------
-- 1. Duplicate thematic areas
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE ta_plan ON COMMIT DROP AS
WITH ta AS (
    SELECT t.id, t.assessment_type_id, t.name,
           (SELECT count(*) FROM questions q
              JOIN assessment_responses r ON r.question_id = q.id
             WHERE q.thematic_area_id = t.id)              AS responses,
           (SELECT count(*) FROM thematic_area_scores s
             WHERE s.thematic_area_id = t.id)              AS scores
      FROM thematic_areas t
), ranked AS (
    SELECT ta.*,
           count(*) OVER (PARTITION BY assessment_type_id, name)           AS copies,
           row_number() OVER (PARTITION BY assessment_type_id, name
                              ORDER BY (responses + scores) DESC, id)      AS rn
      FROM ta
)
SELECT id, assessment_type_id, name, responses, scores, (rn = 1) AS keep
  FROM ranked
 WHERE copies > 1;

SELECT p.assessment_type_id AS type_id, p.name, p.id AS area_id,
       p.responses, p.scores,
       CASE WHEN p.keep THEN 'KEEP' ELSE 'DELETE' END AS action
  FROM ta_plan p
 ORDER BY p.assessment_type_id, p.name, p.keep DESC, p.id;

DO $$
DECLARE bad text;
BEGIN
    SELECT string_agg(id::text, ', ' ORDER BY id) INTO bad
      FROM ta_plan WHERE NOT keep AND (responses > 0 OR scores > 0);
    IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'duplicate thematic areas with assessment data (ids %): nothing was deleted. Send this message back', bad;
    END IF;
END $$;

DELETE FROM thematic_areas
 WHERE id IN (SELECT id FROM ta_plan WHERE NOT keep);

-- -----------------------------------------------------------------------------
-- 2. Duplicate questions inside a thematic area
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE q_plan ON COMMIT DROP AS
WITH q AS (
    SELECT qq.id, qq.thematic_area_id, qq.question_text,
           (SELECT count(*) FROM assessment_responses r
             WHERE r.question_id = qq.id)                  AS responses
      FROM questions qq
), ranked AS (
    SELECT q.*,
           count(*) OVER (PARTITION BY thematic_area_id, question_text)        AS copies,
           row_number() OVER (PARTITION BY thematic_area_id, question_text
                              ORDER BY responses DESC, id)                    AS rn
      FROM q
)
SELECT id, thematic_area_id, question_text, responses, (rn = 1) AS keep
  FROM ranked
 WHERE copies > 1;

SELECT p.thematic_area_id AS area_id, left(p.question_text, 70) AS question,
       p.id AS question_id, p.responses,
       CASE WHEN p.keep THEN 'KEEP' ELSE 'DELETE' END AS action
  FROM q_plan p
 ORDER BY p.thematic_area_id, p.question_text, p.keep DESC, p.id;

DO $$
DECLARE bad text;
BEGIN
    SELECT string_agg(id::text, ', ' ORDER BY id) INTO bad
      FROM q_plan WHERE NOT keep AND responses > 0;
    IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'duplicate questions with responses (ids %): nothing was deleted. Send this message back', bad;
    END IF;
END $$;

DELETE FROM questions
 WHERE id IN (SELECT id FROM q_plan WHERE NOT keep);

-- -----------------------------------------------------------------------------
-- 3. Result (compare with the counts at the top)
-- -----------------------------------------------------------------------------
SELECT (SELECT count(*) FROM thematic_areas)        AS thematic_areas_after,
       (SELECT count(*) FROM questions)             AS questions_after,
       (SELECT count(*) FROM assessment_responses)  AS responses_after,
       (SELECT count(*) FROM thematic_area_scores)  AS area_scores_after,
       (SELECT count(*) FROM (SELECT 1 FROM thematic_areas
                               GROUP BY assessment_type_id, name HAVING count(*) > 1) d)
                                                    AS duplicate_area_names_left,
       (SELECT count(*) FROM (SELECT 1 FROM questions
                               GROUP BY thematic_area_id, question_text HAVING count(*) > 1) d)
                                                    AS duplicate_questions_left;

\echo
\echo '=== Preview above. The transaction is still OPEN. Finish with COMMIT; or ROLLBACK; ==='
