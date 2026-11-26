-- RH SPARS tool update (2026-11-26)
--   * New performance bands: Good 80-100, Average 51-79, Below Acceptable <=50
--   * Retire the HMIS-tool questions already assessed in the thematic registers
--   * Rename "PET kit" to "Pre-eclampsia kit (PET kit)" (the pre-eclampsia kit request is the same item)
--   * Re-order FP areas and HMIS-tool questions to make room for the new questions
--
-- Safe to re-run. Apply AFTER schema-rhspars.sql and BEFORE seed-rhspars-questions.sql
-- (the seed then inserts the new questions: cancer charts/protocols, ibuprofen, extra maternity
-- equipment and emergency medicines, eRegister / EMR module questions).
-- Usage: psql -d fpscore -f migration-rhspars-tool-update-2026-11-26.sql
--        psql -d fpscore -f seed-rhspars-questions.sql

BEGIN;

-- 1. Retired questions stay in the table (past visits keep their responses) but are hidden from new visits.
ALTER TABLE rhspars_questions ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

UPDATE rhspars_questions q
SET is_active = FALSE
FROM rhspars_thematic_areas ta
JOIN rhspars_domains d ON d.id = ta.domain_id
WHERE q.thematic_area_id = ta.id
  AND d.code = 'health_information'
  AND ta.name = 'Availability and utilisation of HMIS tools'
  AND q.question_text IN (
      'Family Planning Register: available',
      'Integrated ANC Register: available',
      'Integrated Maternity Register: available',
      'Electronic Medical Records EMR (e.g., eAFYA, Clinic Master, Ug-EMR): available'
  );

-- 2. Maternity: the pre-eclampsia kit is the existing "PET kit" item. Rename it; if the new wording
--    already exists in the area (seed ran first), retire the old row instead.
UPDATE rhspars_questions q
SET question_text = 'Pre-eclampsia kit (PET kit) available and functional'
FROM rhspars_thematic_areas ta
JOIN rhspars_domains d ON d.id = ta.domain_id
WHERE q.thematic_area_id = ta.id
  AND d.code = 'maternity'
  AND ta.name = 'Essential equipment availability - Maternity'
  AND q.question_text = 'PET kit available and functional'
  AND NOT EXISTS (
      SELECT 1 FROM rhspars_questions x
      WHERE x.thematic_area_id = ta.id
        AND x.question_text = 'Pre-eclampsia kit (PET kit) available and functional'
  );

UPDATE rhspars_questions q
SET is_active = FALSE
FROM rhspars_thematic_areas ta
JOIN rhspars_domains d ON d.id = ta.domain_id
WHERE q.thematic_area_id = ta.id
  AND d.code = 'maternity'
  AND ta.name = 'Essential equipment availability - Maternity'
  AND q.question_text = 'PET kit available and functional';

-- 3. FP thematic areas: Emergency medicines goes in at position 6, later areas move down one.
UPDATE rhspars_thematic_areas ta
SET display_order = v.ord
FROM rhspars_domains d,
     (VALUES
        ('Health Information System - FP Register', 1),
        ('Infrastructure - Family planning confidentiality and space', 2),
        ('Job aids and protocols - Family planning space(s)', 3),
        ('Infection prevention practices - Family planning space(s)', 4),
        ('Essential equipment availability - Family planning', 5),
        ('Emergency medicines - Family planning', 6),
        ('Human resources - Staff training (Family planning)', 7),
        ('Functionality of committees - Department meeting (FP)', 8),
        ('Support supervision - Family planning', 9)
     ) AS v(name, ord)
WHERE ta.domain_id = d.id AND d.code = 'fp' AND ta.name = v.name;

-- 4. HMIS tools: question order after dropping 4 questions and adding the eRegister / EMR module questions.
UPDATE rhspars_questions q
SET display_order = v.ord
FROM rhspars_thematic_areas ta
JOIN rhspars_domains d ON d.id = ta.domain_id,
     (VALUES
        ('Family Planning Register: ten random entries completely filled (where applicable)', 1),
        ('Family Planning Register: monthly summary totals present (where applicable)', 2),
        ('Integrated ANC Register: ten random entries completely filled (where applicable)', 3),
        ('Integrated ANC Register: monthly summary totals present (where applicable)', 4),
        ('Integrated Maternity Register: ten random entries completely filled (where applicable)', 5),
        ('Integrated Maternity Register: monthly summary totals present (where applicable)', 6),
        ('Postnatal Register: available', 7),
        ('Postnatal Register: ten random entries completely filled (where applicable)', 8),
        ('Postnatal Register: monthly summary totals present (where applicable)', 9),
        ('Postnatal Register: eRegister available and functional', 10),
        ('Postnatal Register: EMR functional module (e.g., eAFYA, Clinic Master, Ug-EMR) available and in use', 11),
        ('Immunisation child register: available', 12),
        ('Immunisation child register: ten random entries completely filled (where applicable)', 13),
        ('Immunisation child register: monthly summary totals present (where applicable)', 14),
        ('Immunisation child register: eRegister available and functional', 15),
        ('Immunisation child register: EMR functional module (e.g., eAFYA, Clinic Master, Ug-EMR) available and in use', 16),
        ('Monthly summaries report forms 105: available', 17),
        ('Monthly summaries report forms 105: ten random entries completely filled (where applicable)', 18),
        ('Monthly summaries report forms 105: monthly summary totals present (where applicable)', 19),
        ('Community service registers and Summary Report 097b or eCHIS: available', 20),
        ('Community service registers and Summary Report 097b or eCHIS: ten random entries completely filled (where applicable)', 21),
        ('Community service registers and Summary Report 097b or eCHIS: monthly summary totals present (where applicable)', 22),
        ('Dispensing log: available', 23),
        ('Dispensing log: ten random entries completely filled (where applicable)', 24),
        ('Dispensing log: monthly summary totals present (where applicable)', 25),
        ('Electronic Medical Records EMR (e.g., eAFYA, Clinic Master, Ug-EMR): ten random entries completely filled (where applicable)', 26),
        ('Electronic Medical Records EMR (e.g., eAFYA, Clinic Master, Ug-EMR): monthly summary totals present (where applicable)', 27)
     ) AS v(question_text, ord)
WHERE q.thematic_area_id = ta.id
  AND d.code = 'health_information'
  AND ta.name = 'Availability and utilisation of HMIS tools'
  AND q.question_text = v.question_text;

-- 5. RH SPARS performance bands (separate from the FP proficiency bands).
ALTER TABLE rhspars_assessments ALTER COLUMN performance_level SET DEFAULT 'Below Acceptable';

UPDATE rhspars_assessments
SET performance_level = CASE
    WHEN grand_percentage >= 80 THEN 'Good'
    WHEN grand_percentage > 50 THEN 'Average'
    ELSE 'Below Acceptable'
END;

COMMIT;
