-- Repair geography tables whose id column has no PRIMARY KEY / UNIQUE constraint and holds duplicate ids.
-- Symptom: schema-rhspars.sql fails with
--   ERROR: there is no unique constraint matching given keys for referenced table "facilities"
-- and adding the key fails with  Key (id)=(1) is duplicated.
--
-- For regions, districts, subcounties and facilities (only those that lack a unique id) this script:
--   1. removes rows that are exact copies of another row (same id and same data, ignoring created_at),
--   2. STOPS (and rolls everything back) if different rows still share an id, or an id is NULL,
--      listing the ids so they can be resolved by hand,
--   3. adds the PRIMARY KEY on id,
--   4. moves the id sequence past the highest id.
-- It changes nothing when the tables are already fine. Take a backup first (pg_dump -Fc).
--
-- Usage: psql -h <host> -U postgres -d fpscore -v ON_ERROR_STOP=1 -f repair-geography-duplicate-ids.sql

BEGIN;

DO $$
DECLARE
    tbl     TEXT;
    rel     REGCLASS;
    removed BIGINT;
    dups    TEXT;
    nulls   BIGINT;
    seq     TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['regions', 'districts', 'subcounties', 'facilities'] LOOP
        rel := to_regclass(tbl);
        IF rel IS NULL THEN
            RAISE NOTICE 'Table % not found, skipped', tbl;
            CONTINUE;
        END IF;

        IF EXISTS (
            SELECT 1
            FROM pg_index i
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
            WHERE i.indrelid = rel AND i.indisunique AND i.indisvalid AND i.indimmediate
              AND i.indnatts = 1 AND i.indpred IS NULL AND i.indexprs IS NULL AND a.attname = 'id'
        ) THEN
            RAISE NOTICE '% already has a unique id, left alone', tbl;
            CONTINUE;
        END IF;

        EXECUTE format(
            'DELETE FROM %s a USING %s b
              WHERE a.ctid > b.ctid AND a.id = b.id
                AND (to_jsonb(a) - ''created_at'') = (to_jsonb(b) - ''created_at'')', rel, rel);
        GET DIAGNOSTICS removed = ROW_COUNT;

        EXECUTE format('SELECT COUNT(*) FROM %s WHERE id IS NULL', rel) INTO nulls;
        IF nulls > 0 THEN
            RAISE EXCEPTION '% has % rows with a NULL id; fix them by hand', tbl, nulls;
        END IF;

        EXECUTE format(
            'SELECT string_agg(id::text, '', '' ORDER BY id)
               FROM (SELECT id FROM %s GROUP BY id HAVING COUNT(*) > 1 ORDER BY id LIMIT 25) d', rel) INTO dups;
        IF dups IS NOT NULL THEN
            RAISE EXCEPTION '% has different rows sharing the same id (first ids: %). Nothing was changed; resolve these by hand (see diagnose query in this file header).', tbl, dups;
        END IF;

        IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = rel AND contype = 'p') THEN
            EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I UNIQUE (id)', rel, tbl || '_id_key');
        ELSE
            EXECUTE format('ALTER TABLE %s ADD PRIMARY KEY (id)', rel);
        END IF;

        seq := pg_get_serial_sequence(rel::text, 'id');
        IF seq IS NOT NULL THEN
            EXECUTE format('SELECT setval(%L, COALESCE((SELECT MAX(id) FROM %s), 1))', seq, rel);
        END IF;

        RAISE NOTICE '%: removed % duplicate row(s), unique id added', tbl, removed;
    END LOOP;
END $$;

COMMIT;

-- Diagnose first (read-only), to see what would be removed or needs manual work:
--   SELECT id, COUNT(*) AS copies, COUNT(DISTINCT (subcounty_id, name)) AS different_versions,
--          string_agg(subcounty_id || ': ' || name, ' | ') AS rows
--     FROM facilities GROUP BY id HAVING COUNT(*) > 1 ORDER BY id LIMIT 50;
