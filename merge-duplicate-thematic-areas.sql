-- =============================================================================
-- merge-duplicate-thematic-areas.sql
--
-- Merges duplicate thematic areas / questions and removes the copies, WITHOUT
-- losing any assessment answer or area score.
--
-- Why they exist: thematic_areas and questions have no unique key on
-- (assessment_type_id, name) / (thematic_area_id, question_text), so running
-- seed-questions.sql again inserts every area again, and copies the questions
-- into the old area as well. The form then shows every section twice, so
-- assessments recorded answers on BOTH copies.
--
-- What it does, in ONE transaction:
--   * Areas with the same name in the same assessment type form a group. The copy
--     with the most assessment data is kept (lowest id on a tie); the others are
--     deleted.
--   * Questions with the same text inside a group are merged into one question of
--     the kept area (the one with the most answers).
--   * Answers: each assessment keeps ONE answer per question. If it answered both
--     the original and the copy, the original's answer is kept and the copy's is
--     dropped. If it answered only the copy, that answer is MOVED to the original.
--   * Area scores (thematic_area_scores) are merged the same way.
--   * Safety checks: stops (and changes nothing) if a copy has an answered
--     question whose text does not exist in the kept area. At the end it proves
--     that every (assessment, area, question) that had an answer still has one and
--     no new ones appeared; otherwise it raises an error.
--
-- NOT changed: the assessments table. The totals/percentages/levels that were
-- stored when each assessment was submitted stay exactly as reported (they may
-- include the duplicated sections, because the form showed them twice).
--
-- Run it on the server (take a backup first):
--   pg_dump -U postgres -Fc fpscore > /tmp/fpscore-backup.dump
--   psql -U postgres -d fpscore -v ON_ERROR_STOP=1 -f merge-duplicate-thematic-areas.sql
-- It stops with the transaction still OPEN and prints a summary. Then type:
--   COMMIT;      -- saves
--   ROLLBACK;    -- changes nothing
-- (or pass -c "COMMIT" / -c "ROLLBACK" after -f)
-- =============================================================================

\pset pager off

BEGIN;

SELECT (SELECT count(*) FROM thematic_areas)        AS thematic_areas_before,
       (SELECT count(*) FROM questions)             AS questions_before,
       (SELECT count(*) FROM assessments)           AS assessments,
       (SELECT count(*) FROM assessment_responses)  AS responses_before,
       (SELECT count(*) FROM thematic_area_scores)  AS area_scores_before;

-- Snapshot of what has been answered / scored (by NAME and TEXT, not by id), used
-- at the end to prove nothing was lost
CREATE TEMP TABLE snap_resp ON COMMIT DROP AS
SELECT DISTINCT r.assessment_id, t.assessment_type_id, t.name AS area_name, q.question_text
  FROM assessment_responses r
  JOIN questions q ON q.id = r.question_id
  JOIN thematic_areas t ON t.id = q.thematic_area_id;

CREATE TEMP TABLE snap_score ON COMMIT DROP AS
SELECT DISTINCT s.assessment_id, t.assessment_type_id, t.name AS area_name
  FROM thematic_area_scores s
  JOIN thematic_areas t ON t.id = s.thematic_area_id;

-- -----------------------------------------------------------------------------
-- 1. Which area of each group is kept
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE area_map ON COMMIT DROP AS
WITH ta AS (
    SELECT t.id, t.assessment_type_id, t.name,
           (SELECT count(*) FROM questions q
              JOIN assessment_responses r ON r.question_id = q.id
             WHERE q.thematic_area_id = t.id)              AS responses,
           (SELECT count(*) FROM thematic_area_scores s
             WHERE s.thematic_area_id = t.id)              AS scores
      FROM thematic_areas t
)
SELECT id AS area_id, assessment_type_id, name, responses, scores,
       first_value(id) OVER (PARTITION BY assessment_type_id, name
                             ORDER BY (responses + scores) DESC, id) AS keep_id
  FROM ta;

SELECT m.assessment_type_id AS type_id, left(m.name, 60) AS thematic_area, m.area_id,
       m.responses, m.scores,
       CASE WHEN m.area_id = m.keep_id THEN 'KEEP' ELSE 'MERGE INTO ' || m.keep_id || ' + DELETE' END AS action
  FROM area_map m
 WHERE EXISTS (SELECT 1 FROM area_map x WHERE x.keep_id = m.keep_id AND x.area_id <> x.keep_id)
 ORDER BY m.assessment_type_id, m.name, (m.area_id <> m.keep_id), m.area_id;

-- -----------------------------------------------------------------------------
-- 2. Which question each question is merged into (same text, in the kept area)
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE q_map ON COMMIT DROP AS
WITH q AS (
    SELECT qq.id, qq.thematic_area_id, qq.question_text, am.keep_id,
           (SELECT count(*) FROM assessment_responses r WHERE r.question_id = qq.id) AS responses
      FROM questions qq
      JOIN area_map am ON am.area_id = qq.thematic_area_id
), best AS (
    SELECT DISTINCT ON (keep_id, question_text) keep_id, question_text, id AS target_id
      FROM q
     WHERE thematic_area_id = keep_id
     ORDER BY keep_id, question_text, responses DESC, id
)
SELECT q.id AS question_id, q.thematic_area_id AS area_id, q.keep_id, q.question_text,
       q.responses, b.target_id
  FROM q
  LEFT JOIN best b ON b.keep_id = q.keep_id AND b.question_text = q.question_text;

-- a copy question that has answers but no same-text question in the kept area:
-- cannot be merged automatically
DO $$
DECLARE bad text;
BEGIN
    SELECT string_agg('#' || question_id || ' "' || left(question_text, 60) || '"', '; ' ORDER BY question_id)
      INTO bad
      FROM (SELECT * FROM q_map WHERE target_id IS NULL AND responses > 0 ORDER BY question_id LIMIT 10) x;
    IF bad IS NOT NULL THEN
        RAISE EXCEPTION 'these questions have answers but no matching question in the kept area, so nothing was changed: %. Send this message back', bad;
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Answers: one per assessment and question. The answer already on the kept
--    question wins, otherwise the lowest id is moved there.
-- -----------------------------------------------------------------------------
CREATE TEMP TABLE r_plan ON COMMIT DROP AS
SELECT r.id AS response_id, r.assessment_id, r.question_id, r.response, m.target_id,
       row_number() OVER (PARTITION BY r.assessment_id, m.target_id
                          ORDER BY (r.question_id = m.target_id) DESC, r.id) AS rn
  FROM assessment_responses r
  JOIN q_map m ON m.question_id = r.question_id
 WHERE m.target_id IS NOT NULL;

CREATE TEMP TABLE s_plan ON COMMIT DROP AS
SELECT s.id AS score_id, s.assessment_id, s.thematic_area_id, am.keep_id,
       row_number() OVER (PARTITION BY s.assessment_id, am.keep_id
                          ORDER BY (s.thematic_area_id = am.keep_id) DESC, s.id) AS rn
  FROM thematic_area_scores s
  JOIN area_map am ON am.area_id = s.thematic_area_id;

SELECT (SELECT count(*) FROM area_map WHERE area_id <> keep_id)                            AS areas_to_delete,
       (SELECT count(*) FROM q_map WHERE question_id <> COALESCE(target_id, -1))           AS questions_to_delete,
       (SELECT count(*) FROM r_plan WHERE rn = 1 AND question_id <> target_id)             AS answers_moved,
       (SELECT count(*) FROM r_plan WHERE rn > 1)                                          AS duplicate_answers_dropped,
       (SELECT count(*) FROM r_plan d JOIN r_plan k
                ON k.assessment_id = d.assessment_id AND k.target_id = d.target_id AND k.rn = 1
         WHERE d.rn > 1 AND d.response <> k.response)                                      AS dropped_with_a_different_value,
       (SELECT count(*) FROM s_plan WHERE rn = 1 AND thematic_area_id <> keep_id)          AS area_scores_moved,
       (SELECT count(*) FROM s_plan WHERE rn > 1)                                          AS duplicate_area_scores_dropped;

DELETE FROM assessment_responses WHERE id IN (SELECT response_id FROM r_plan WHERE rn > 1);

UPDATE assessment_responses r SET question_id = p.target_id
  FROM r_plan p
 WHERE p.response_id = r.id AND p.rn = 1 AND r.question_id <> p.target_id;

DELETE FROM thematic_area_scores WHERE id IN (SELECT score_id FROM s_plan WHERE rn > 1);

UPDATE thematic_area_scores s SET thematic_area_id = p.keep_id
  FROM s_plan p
 WHERE p.score_id = s.id AND p.rn = 1 AND s.thematic_area_id <> p.keep_id;

-- -----------------------------------------------------------------------------
-- 4. Delete the duplicate questions of the kept areas, then the copy areas
--    (their remaining questions go with them; nothing answered is left on them)
-- -----------------------------------------------------------------------------
DELETE FROM questions
 WHERE id IN (SELECT question_id FROM q_map WHERE area_id = keep_id AND question_id <> target_id);

DELETE FROM thematic_areas
 WHERE id IN (SELECT area_id FROM area_map WHERE area_id <> keep_id);

-- -----------------------------------------------------------------------------
-- 5. Proof that nothing was lost
-- -----------------------------------------------------------------------------
DO $$
DECLARE lost bigint; added bigint; lost_s bigint; added_s bigint;
BEGIN
    CREATE TEMP TABLE now_resp ON COMMIT DROP AS
    SELECT DISTINCT r.assessment_id, t.assessment_type_id, t.name AS area_name, q.question_text
      FROM assessment_responses r
      JOIN questions q ON q.id = r.question_id
      JOIN thematic_areas t ON t.id = q.thematic_area_id;
    CREATE TEMP TABLE now_score ON COMMIT DROP AS
    SELECT DISTINCT s.assessment_id, t.assessment_type_id, t.name AS area_name
      FROM thematic_area_scores s
      JOIN thematic_areas t ON t.id = s.thematic_area_id;

    SELECT count(*) INTO lost    FROM (SELECT * FROM snap_resp  EXCEPT SELECT * FROM now_resp)  x;
    SELECT count(*) INTO added   FROM (SELECT * FROM now_resp   EXCEPT SELECT * FROM snap_resp) x;
    SELECT count(*) INTO lost_s  FROM (SELECT * FROM snap_score EXCEPT SELECT * FROM now_score) x;
    SELECT count(*) INTO added_s FROM (SELECT * FROM now_score  EXCEPT SELECT * FROM snap_score) x;
    IF lost > 0 OR added > 0 OR lost_s > 0 OR added_s > 0 THEN
        RAISE EXCEPTION 'check failed (answers lost %, added %, area scores lost %, added %): nothing was saved', lost, added, lost_s, added_s;
    END IF;
    RAISE NOTICE 'check passed: every answered question and scored area is still there';
END $$;

SELECT (SELECT count(*) FROM thematic_areas)        AS thematic_areas_after,
       (SELECT count(*) FROM questions)             AS questions_after,
       (SELECT count(*) FROM assessment_responses)  AS responses_after,
       (SELECT count(*) FROM thematic_area_scores)  AS area_scores_after,
       (SELECT count(*) FROM (SELECT 1 FROM thematic_areas
                               GROUP BY assessment_type_id, name HAVING count(*) > 1) d) AS duplicate_areas_left,
       (SELECT count(*) FROM (SELECT 1 FROM questions
                               GROUP BY thematic_area_id, question_text HAVING count(*) > 1) d) AS duplicate_questions_left;

\echo
\echo '=== Summary above. The transaction is still OPEN. Finish with COMMIT; or ROLLBACK; ==='
