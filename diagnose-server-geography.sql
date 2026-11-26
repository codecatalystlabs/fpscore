-- READ-ONLY. Reports the state of the geography tables and the tables that point at facilities.
-- Changes nothing. Send the output (the NOTICE lines) back if the repair script stops.
--
-- Usage: psql -h localhost -U postgres -d fpscore -f diagnose-server-geography.sql

DO $$
DECLARE
    tbl      TEXT;
    rel      REGCLASS;
    total    BIGINT;
    distinct_ids BIGINT;
    nulls    BIGINT;
    exact_extra BIGINT;
    conflicting BIGINT;
    has_key  BOOLEAN;
    sample   TEXT;
    spec     TEXT;
    col      TEXT;
    n_rows   BIGINT;
    n_ids    BIGINT;
BEGIN
    RAISE NOTICE '== Database % ==', current_database();

    FOREACH tbl IN ARRAY ARRAY['regions', 'districts', 'subcounties', 'facilities'] LOOP
        rel := to_regclass(tbl);
        IF rel IS NULL THEN
            RAISE NOTICE '% : MISSING', tbl;
            CONTINUE;
        END IF;

        has_key := EXISTS (
            SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
            WHERE i.indrelid = rel AND i.indisunique AND i.indisvalid AND i.indimmediate
              AND i.indnatts = 1 AND i.indpred IS NULL AND i.indexprs IS NULL AND a.attname = 'id');

        EXECUTE format('SELECT COUNT(*), COUNT(DISTINCT id), COUNT(*) FILTER (WHERE id IS NULL) FROM %s', rel)
            INTO total, distinct_ids, nulls;
        EXECUTE format('SELECT COUNT(*) - COUNT(DISTINCT to_jsonb(t) - ''created_at'') FROM %s t', rel)
            INTO exact_extra;
        EXECUTE format(
            'SELECT COUNT(*) FROM (SELECT id FROM %s t GROUP BY id
               HAVING COUNT(DISTINCT to_jsonb(t) - ''created_at'') > 1) x', rel)
            INTO conflicting;

        RAISE NOTICE '% : rows=% distinct_ids=% null_ids=% unique_id_constraint=% exact_duplicate_rows=% ids_with_different_rows=%',
            tbl, total, distinct_ids, nulls, has_key, exact_extra, conflicting;

        IF conflicting > 0 THEN
            EXECUTE format(
                'SELECT string_agg(s, E''\n    '') FROM (
                   SELECT id || ' || quote_literal(' => ') || ' || string_agg(DISTINCT (to_jsonb(t) - ''created_at'' - ''id'')::text, '' || '') AS s
                   FROM %s t GROUP BY id
                   HAVING COUNT(DISTINCT to_jsonb(t) - ''created_at'') > 1
                   ORDER BY id LIMIT 8) z', rel)
                INTO sample;
            RAISE NOTICE '    conflicting examples:%    %', E'\n', sample;
        END IF;
    END LOOP;

    RAISE NOTICE '== Tables that point at facilities ==';
    FOREACH spec IN ARRAY ARRAY['health_workers.facility_id', 'assessments.facility_id',
                                'user_admin_areas.facility_id', 'rhspars_assessments.facility_id'] LOOP
        tbl := split_part(spec, '.', 1);
        col := split_part(spec, '.', 2);
        IF to_regclass(tbl) IS NULL THEN
            RAISE NOTICE '% : table does not exist', tbl;
            CONTINUE;
        END IF;
        EXECUTE format('SELECT COUNT(*) FILTER (WHERE %I IS NOT NULL), COUNT(DISTINCT %I) FROM %I', col, col, tbl)
            INTO n_rows, n_ids;
        RAISE NOTICE '% : rows_with_facility=% distinct_facility_ids=%', tbl, n_rows, n_ids;
    END LOOP;

    RAISE NOTICE '== Foreign keys already pointing at facilities ==';
    FOR tbl, col IN
        SELECT conrelid::regclass::text, conname FROM pg_constraint
        WHERE contype = 'f' AND confrelid = to_regclass('facilities')
    LOOP
        RAISE NOTICE '% : %', tbl, col;
    END LOOP;
END $$;
