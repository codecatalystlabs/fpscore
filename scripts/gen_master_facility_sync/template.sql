-- =============================================================================
-- sync-master-facilities.sql
--
-- Generated from the master facility list "__SOURCE__" (__COUNT__ facilities).
-- Regenerate it with:
--   go run ./scripts/gen_master_facility_sync -in "<MasterFacility.xlsx>" -out sync-master-facilities.sql
--
-- WHAT IT DOES
--   The master list is the source of truth for the geography:
--   region -> district -> subcounty -> facility.  Existing facilities KEEP their
--   id (so health workers, assessments, user areas and RH SPARS visits stay
--   attached); they are matched to the list, moved to the right
--   subcounty/district/region, renamed to the list's name, and stamped with the
--   list's uid (new column facilities.uid, the DHIS2 organisation unit uid).
--
--   A facility is identified by its uid, never by its name alone. Matching an
--   existing row to a list row goes through these passes, in this order, each one
--   pairing rows one-to-one:
--     uid                  already stamped by an earlier run
--     exact                same district + subcounty + name
--     district+name        same district and name (subcounty differs)
--     district+similar     same district, name equal ignoring case/punctuation/spaces
--     unique name          name appears once in the list and once in the database
--     unique similar name  same, ignoring case/punctuation/spaces
--   Same-name facilities are therefore never merged: each list row is paired with
--   at most one database row and vice versa.
--
--   * districts are moved to the region the list gives them (e.g. Kampala District
--     -> Kampala, Terego District -> West Nile);
--   * missing regions / districts / subcounties are added;
--   * list facilities with no database match are added;
--   * database facilities that match nothing in the list are LEFT AS THEY ARE
--     (they may have data attached) and are listed in facility_sync_log;
--   * subcounties that end up empty, are not in the list and are not used by any
--     user area are removed;
--   * nothing else is deleted. Duplicate rows for the same id (the cause of the
--     "Key (id)=(1) is duplicated" error) are cleaned: exact copies are removed,
--     different rows that share an id get a new id (the best match to the list
--     keeps the id).
--   * every change is written to the table facility_sync_log (old and new
--     subcounty / district / region / name) so it can be reviewed.
--
--   Everything runs in ONE transaction: any error rolls everything back.
--   The script deliberately does NOT commit. It leaves the transaction open and you
--   finish it with a second -c argument (works with any psql version, 9.6+).
--   If you forget it, or anything fails, the session ends and nothing is saved.
--
-- USAGE (take a backup first!)
--   pg_dump -U postgres -Fc fpscore > /tmp/fpscore-backup.dump
--
--   Dry run (prints the report, then ROLLS BACK):
--     psql -U postgres -d fpscore -v ON_ERROR_STOP=1 -f sync-master-facilities.sql -c "ROLLBACK"
--   Real run (saves the changes):
--     psql -U postgres -d fpscore -v ON_ERROR_STOP=1 -f sync-master-facilities.sql -c "COMMIT"
-- =============================================================================

BEGIN;

CREATE TEMP TABLE mf (
    uid       varchar(20) PRIMARY KEY,
    name      text NOT NULL,
    subcounty text NOT NULL,
    district  text NOT NULL,
    region    text NOT NULL,
    nn        text
) ON COMMIT DROP;

INSERT INTO mf (uid, name, subcounty, district, region) VALUES
__VALUES__;

UPDATE mf SET nn = regexp_replace(lower(name), '[^a-z0-9]', '', 'g');

-- -----------------------------------------------------------------------------
-- 0. regions / districts / subcounties: unique key on id + sequence
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    t         text;
    n         bigint;
    bad       text;
    has_pk    boolean;
    has_uniq  boolean;
    seq       text;
BEGIN
    FOREACH t IN ARRAY ARRAY['regions', 'districts', 'subcounties'] LOOP
        IF to_regclass('public.' || t) IS NULL THEN
            RAISE EXCEPTION 'table public.% does not exist on this database', t;
        END IF;

        SELECT EXISTS (
            SELECT 1 FROM pg_index i
            WHERE i.indrelid = ('public.' || t)::regclass
              AND i.indisunique AND i.indisvalid AND i.indimmediate
              AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnatts = 1
              AND i.indkey[0] = (SELECT a.attnum FROM pg_attribute a
                                 WHERE a.attrelid = ('public.' || t)::regclass AND a.attname = 'id')
        ) INTO has_uniq;

        IF has_uniq THEN
            RAISE NOTICE '0. % : id already unique', t;
        ELSE
            EXECUTE format('SELECT count(*) FROM public.%I WHERE id IS NULL', t) INTO n;
            IF n > 0 THEN
                RAISE EXCEPTION '% rows in public.% have a NULL id - fix them manually first', n, t;
            END IF;

            EXECUTE format(
                'DELETE FROM public.%1$I a USING public.%1$I b
                  WHERE a.ctid > b.ctid AND a.id = b.id
                    AND (to_jsonb(a) - ''created_at'') = (to_jsonb(b) - ''created_at'')', t);
            GET DIAGNOSTICS n = ROW_COUNT;
            RAISE NOTICE '0. % : % exact duplicate rows removed', t, n;

            EXECUTE format(
                'SELECT string_agg(id::text, '', '' ORDER BY id)
                   FROM (SELECT id FROM public.%I GROUP BY id HAVING count(*) > 1 ORDER BY id LIMIT 20) x', t)
              INTO bad;
            IF bad IS NOT NULL THEN
                RAISE EXCEPTION 'public.% has ids used by DIFFERENT rows (e.g. %). Run diagnose-server-geography.sql and send the output', t, bad;
            END IF;

            SELECT EXISTS (SELECT 1 FROM pg_index i
                            WHERE i.indrelid = ('public.' || t)::regclass AND i.indisprimary)
              INTO has_pk;
            IF has_pk THEN
                EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I UNIQUE (id)', t, t || '_id_key');
            ELSE
                EXECUTE format('ALTER TABLE public.%I ADD PRIMARY KEY (id)', t);
            END IF;
            RAISE NOTICE '0. % : unique key on id added', t;
        END IF;

        seq := pg_get_serial_sequence('public.' || t, 'id');
        IF seq IS NULL THEN
            EXECUTE format('CREATE SEQUENCE IF NOT EXISTS public.%I OWNED BY public.%I.id', t || '_id_seq', t);
            EXECUTE format('ALTER TABLE public.%I ALTER COLUMN id SET DEFAULT nextval(%L)', t, 'public.' || t || '_id_seq');
            seq := 'public.' || t || '_id_seq';
        END IF;
        IF NOT EXISTS (SELECT 1 FROM information_schema.columns c
                        WHERE c.table_schema = 'public' AND c.table_name = t AND c.column_name = 'id'
                          AND (c.column_default IS NOT NULL OR c.is_identity = 'YES')) THEN
            EXECUTE format('ALTER TABLE public.%I ALTER COLUMN id SET DEFAULT nextval(%L)', t, seq);
            RAISE NOTICE '0. % : default for id restored', t;
        END IF;
        EXECUTE format('SELECT setval(%L, GREATEST((SELECT max(id) FROM public.%I), 1))', seq, t);
    END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 1. facilities: uid column, duplicate ids, keys
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    n     bigint;
    seq   text;
    r     record;
BEGIN
    IF to_regclass('public.facilities') IS NULL THEN
        CREATE TABLE public.facilities (
            id           SERIAL PRIMARY KEY,
            subcounty_id INTEGER NOT NULL,
            name         VARCHAR(255) NOT NULL,
            created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        );
        RAISE NOTICE 'public.facilities did not exist - created';
    END IF;

    ALTER TABLE public.facilities ADD COLUMN IF NOT EXISTS uid varchar(20);

    SELECT count(*) INTO n FROM public.facilities WHERE id IS NULL;
    IF n > 0 THEN
        RAISE EXCEPTION '% facilities have a NULL id - fix them manually first', n;
    END IF;

    RAISE NOTICE 'facilities before: % rows (% distinct ids)',
        (SELECT count(*) FROM public.facilities), (SELECT count(DISTINCT id) FROM public.facilities);

    -- names are not unique: drop UNIQUE(subcounty_id, name) if it exists
    FOR r IN
        SELECT i.indexrelid::regclass::text AS idx, c.conname
          FROM pg_index i
          LEFT JOIN pg_constraint c ON c.conindid = i.indexrelid AND c.contype = 'u'
         WHERE i.indrelid = 'public.facilities'::regclass
           AND i.indisunique AND NOT i.indisprimary AND i.indnatts = 2
           AND i.indkey::int2[] @> ARRAY[
                 (SELECT a.attnum FROM pg_attribute a
                   WHERE a.attrelid = 'public.facilities'::regclass AND a.attname = 'subcounty_id'),
                 (SELECT a.attnum FROM pg_attribute a
                   WHERE a.attrelid = 'public.facilities'::regclass AND a.attname = 'name')
               ]::int2[]
    LOOP
        IF r.conname IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.facilities DROP CONSTRAINT %I', r.conname);
        ELSE
            EXECUTE format('DROP INDEX %s', r.idx);
        END IF;
        RAISE NOTICE '1. unique (subcounty_id, name) dropped: %', r.idx;
    END LOOP;

    -- exact copies (same id, subcounty, name, uid)
    DELETE FROM public.facilities a USING public.facilities b
     WHERE a.ctid > b.ctid AND a.id = b.id
       AND a.subcounty_id IS NOT DISTINCT FROM b.subcounty_id
       AND a.name IS NOT DISTINCT FROM b.name
       AND a.uid IS NOT DISTINCT FROM b.uid;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '1. exact duplicate rows removed: %', n;

    -- sequence
    seq := pg_get_serial_sequence('public.facilities', 'id');
    IF seq IS NULL THEN
        CREATE SEQUENCE IF NOT EXISTS public.facilities_id_seq OWNED BY public.facilities.id;
        ALTER TABLE public.facilities ALTER COLUMN id SET DEFAULT nextval('public.facilities_id_seq');
        seq := 'public.facilities_id_seq';
        RAISE NOTICE '1. sequence facilities_id_seq created';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns c
                    WHERE c.table_schema = 'public' AND c.table_name = 'facilities' AND c.column_name = 'id'
                      AND (c.column_default IS NOT NULL OR c.is_identity = 'YES')) THEN
        EXECUTE format('ALTER TABLE public.facilities ALTER COLUMN id SET DEFAULT nextval(%L)', seq);
        RAISE NOTICE '1. default for facilities.id restored';
    END IF;
    PERFORM setval(seq, GREATEST((SELECT max(id) FROM public.facilities), 1));

    -- different rows that share an id: the row that fits the master list best keeps
    -- the id, the others get a new id (nothing is deleted)
    CREATE TEMP TABLE _ranked ON COMMIT DROP AS
    SELECT f.ctid AS rid, f.id,
           row_number() OVER (
               PARTITION BY f.id
               ORDER BY (CASE
                           WHEN EXISTS (SELECT 1 FROM mf m WHERE m.uid = f.uid) THEN 4
                           WHEN EXISTS (SELECT 1 FROM mf m WHERE m.name = f.name
                                           AND m.subcounty = sc.name AND m.district = d.name) THEN 3
                           WHEN EXISTS (SELECT 1 FROM mf m WHERE m.name = f.name) THEN 2
                           WHEN EXISTS (SELECT 1 FROM mf m
                                         WHERE m.nn = regexp_replace(lower(f.name), '[^a-z0-9]', '', 'g')) THEN 1
                           ELSE 0 END) DESC, f.ctid) AS rn
      FROM public.facilities f
      LEFT JOIN public.subcounties sc ON sc.id = f.subcounty_id
      LEFT JOIN public.districts d ON d.id = sc.district_id
     WHERE f.id IN (SELECT id FROM public.facilities GROUP BY id HAVING count(*) > 1);

    UPDATE public.facilities f SET id = nextval(seq::regclass)
      FROM _ranked rk WHERE f.ctid = rk.rid AND rk.rn > 1;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '1. different rows that shared an id, given a new id: %', n;

    -- keys
    IF NOT EXISTS (
        SELECT 1 FROM pg_index i
         WHERE i.indrelid = 'public.facilities'::regclass
           AND i.indisunique AND i.indisvalid AND i.indimmediate
           AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnatts = 1
           AND i.indkey[0] = (SELECT a.attnum FROM pg_attribute a
                               WHERE a.attrelid = 'public.facilities'::regclass AND a.attname = 'id')
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = 'public.facilities'::regclass AND i.indisprimary) THEN
            ALTER TABLE public.facilities ADD CONSTRAINT facilities_id_key UNIQUE (id);
        ELSE
            ALTER TABLE public.facilities ADD PRIMARY KEY (id);
        END IF;
        RAISE NOTICE '1. unique key on facilities.id added';
    END IF;

    CREATE UNIQUE INDEX IF NOT EXISTS facilities_uid_key ON public.facilities (uid) WHERE uid IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_facilities_subcounty ON public.facilities (subcounty_id);

    CREATE TABLE IF NOT EXISTS public.facility_sync_log (
        id            bigserial PRIMARY KEY,
        run_at        timestamp DEFAULT CURRENT_TIMESTAMP,
        action        text NOT NULL,          -- updated | added | unmatched
        pass          text,
        facility_id   integer,
        uid           varchar(20),
        old_name      text, old_subcounty text, old_district text, old_region text,
        new_name      text, new_subcounty text, new_district text, new_region text
    );
END $$;

-- snapshot of where every facility is NOW (before anything moves)
CREATE TEMP TABLE dbf ON COMMIT DROP AS
SELECT f.id, f.uid, f.name,
       regexp_replace(lower(f.name), '[^a-z0-9]', '', 'g') AS nn,
       sc.name AS subcounty, d.name AS district, r.name AS region
  FROM public.facilities f
  LEFT JOIN public.subcounties sc ON sc.id = f.subcounty_id
  LEFT JOIN public.districts d ON d.id = sc.district_id
  LEFT JOIN public.regions r ON r.id = d.region_id;

-- -----------------------------------------------------------------------------
-- 2. geography from the master list: regions, districts, subcounties
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    n    bigint;
    ids  text;
BEGIN
    SELECT string_agg(x.district, ', ' ORDER BY x.district) INTO ids
      FROM (SELECT district FROM mf GROUP BY district HAVING count(DISTINCT region) > 1 LIMIT 10) x;
    IF ids IS NOT NULL THEN
        RAISE EXCEPTION 'the master list puts these districts in more than one region: %', ids;
    END IF;

    INSERT INTO public.regions (name)
    SELECT DISTINCT m.region FROM mf m
     WHERE NOT EXISTS (SELECT 1 FROM public.regions r WHERE r.name = m.region);
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '2. regions added: %', n;

    SELECT string_agg(d.name || ' (' || COALESCE(rr.name, '?') || ' -> ' || x.region || ')', ', ' ORDER BY d.name)
      INTO ids
      FROM public.districts d
      JOIN (SELECT DISTINCT region, district FROM mf) x ON x.district = d.name
      JOIN public.regions r ON r.name = x.region
      LEFT JOIN public.regions rr ON rr.id = d.region_id
     WHERE d.region_id IS DISTINCT FROM r.id;

    UPDATE public.districts d SET region_id = r.id
      FROM (SELECT DISTINCT region, district FROM mf) x
      JOIN public.regions r ON r.name = x.region
     WHERE d.name = x.district AND d.region_id IS DISTINCT FROM r.id;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '2. districts moved to another region: %  %', n, COALESCE(ids, '');

    INSERT INTO public.districts (region_id, name)
    SELECT r.id, x.district
      FROM (SELECT DISTINCT region, district FROM mf) x
      JOIN public.regions r ON r.name = x.region
     WHERE NOT EXISTS (SELECT 1 FROM public.districts d WHERE d.name = x.district);
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '2. districts added: %', n;

    CREATE TEMP TABLE _dmap ON COMMIT DROP AS
    SELECT d.name AS district, min(d.id) AS district_id
      FROM public.districts d
     WHERE d.name IN (SELECT district FROM mf)
     GROUP BY d.name;

    INSERT INTO public.subcounties (district_id, name)
    SELECT dm.district_id, x.subcounty
      FROM (SELECT DISTINCT district, subcounty FROM mf) x
      JOIN _dmap dm ON dm.district = x.district
     WHERE NOT EXISTS (SELECT 1 FROM public.subcounties s
                        WHERE s.district_id = dm.district_id AND s.name = x.subcounty);
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '2. subcounties added: %', n;

    CREATE TEMP TABLE _sc_map ON COMMIT DROP AS
    SELECT x.district, x.subcounty, min(s.id) AS subcounty_id
      FROM (SELECT DISTINCT district, subcounty FROM mf) x
      JOIN _dmap dm ON dm.district = x.district
      JOIN public.subcounties s ON s.district_id = dm.district_id AND s.name = x.subcounty
     GROUP BY x.district, x.subcounty;
END $$;

-- -----------------------------------------------------------------------------
-- 3. match existing facilities to the master list (one-to-one, in passes)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    p    record;
    n    bigint;
    seq  text;
BEGIN
    CREATE TEMP TABLE _m (
        db_id   integer PRIMARY KEY,
        mf_uid  varchar(20) NOT NULL UNIQUE,
        pass    text NOT NULL
    ) ON COMMIT DROP;

    INSERT INTO _m (db_id, mf_uid, pass)
    SELECT d.id, m.uid, 'uid' FROM dbf d JOIN mf m ON m.uid = d.uid;

    FOR p IN
        SELECT * FROM (VALUES
            (1, 'exact',                'd.district || ''|'' || d.subcounty || ''|'' || d.name',
                                        'm.district || ''|'' || m.subcounty || ''|'' || m.name', false),
            (2, 'district+name',        'd.district || ''|'' || d.name',
                                        'm.district || ''|'' || m.name', false),
            (3, 'district+similar name','d.district || ''|'' || d.nn',
                                        'm.district || ''|'' || m.nn', false),
            (4, 'unique name',          'd.name', 'm.name', true),
            (5, 'unique similar name',  'd.nn',   'm.nn',   true)
        ) AS t(ord, pass, dk, mk, uniq)
        ORDER BY ord
    LOOP
        EXECUTE format($q$
            INSERT INTO _m (db_id, mf_uid, pass)
            SELECT a.id, b.uid, %L
              FROM (SELECT d.id, %s AS k,
                           row_number() OVER (PARTITION BY %s ORDER BY d.id) AS rn,
                           count(*)     OVER (PARTITION BY %s) AS c
                      FROM dbf d
                     WHERE NOT EXISTS (SELECT 1 FROM _m x WHERE x.db_id = d.id)) a
              JOIN (SELECT m.uid, %s AS k,
                           row_number() OVER (PARTITION BY %s ORDER BY m.uid) AS rn,
                           count(*)     OVER (PARTITION BY %s) AS c
                      FROM mf m
                     WHERE NOT EXISTS (SELECT 1 FROM _m x WHERE x.mf_uid = m.uid)) b
                ON a.k = b.k AND a.rn = b.rn
             WHERE a.k IS NOT NULL AND (NOT %L::boolean OR (a.c = 1 AND b.c = 1))
        $q$, p.pass, p.dk, p.dk, p.dk, p.mk, p.mk, p.mk, p.uniq);
    END LOOP;

    FOR p IN SELECT pass, count(*) AS c FROM _m GROUP BY pass ORDER BY pass LOOP
        RAISE NOTICE '3. matched by %: %', p.pass, p.c;
    END LOOP;

    -- audit log (old position -> new position) before anything changes
    DELETE FROM public.facility_sync_log WHERE action = 'unmatched';

    INSERT INTO public.facility_sync_log
        (action, pass, facility_id, uid, old_name, old_subcounty, old_district, old_region,
         new_name, new_subcounty, new_district, new_region)
    SELECT 'updated', mt.pass, d.id, m.uid, d.name, d.subcounty, d.district, d.region,
           m.name, m.subcounty, m.district, m.region
      FROM _m mt
      JOIN mf m ON m.uid = mt.mf_uid
      JOIN dbf d ON d.id = mt.db_id
     WHERE d.name IS DISTINCT FROM m.name
        OR d.subcounty IS DISTINCT FROM m.subcounty
        OR d.district IS DISTINCT FROM m.district
        OR d.region IS DISTINCT FROM m.region;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '3. facilities whose name / subcounty / district / region changes: %', n;

    UPDATE public.facilities f
       SET subcounty_id = sm.subcounty_id, name = m.name, uid = m.uid
      FROM _m mt
      JOIN mf m ON m.uid = mt.mf_uid
      JOIN _sc_map sm ON sm.district = m.district AND sm.subcounty = m.subcounty
     WHERE f.id = mt.db_id
       AND (f.subcounty_id IS DISTINCT FROM sm.subcounty_id
            OR f.name IS DISTINCT FROM m.name
            OR f.uid IS DISTINCT FROM m.uid);
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '3. facility rows updated: %', n;

    -- list facilities that have no match: add them
    seq := pg_get_serial_sequence('public.facilities', 'id');
    PERFORM setval(seq, GREATEST((SELECT max(id) FROM public.facilities), 1));

    INSERT INTO public.facilities (subcounty_id, name, uid)
    SELECT sm.subcounty_id, m.name, m.uid
      FROM mf m
      JOIN _sc_map sm ON sm.district = m.district AND sm.subcounty = m.subcounty
     WHERE NOT EXISTS (SELECT 1 FROM _m x WHERE x.mf_uid = m.uid)
     ORDER BY m.region, m.district, m.subcounty, m.name, m.uid;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '3. facilities added from the master list: %', n;

    INSERT INTO public.facility_sync_log
        (action, facility_id, uid, new_name, new_subcounty, new_district, new_region)
    SELECT 'added', f.id, m.uid, m.name, m.subcounty, m.district, m.region
      FROM mf m
      JOIN public.facilities f ON f.uid = m.uid
     WHERE NOT EXISTS (SELECT 1 FROM _m x WHERE x.mf_uid = m.uid);

    -- database facilities that match nothing in the list: left as they are
    INSERT INTO public.facility_sync_log
        (action, facility_id, old_name, old_subcounty, old_district, old_region)
    SELECT 'unmatched', d.id, d.name, d.subcounty, d.district, d.region
      FROM dbf d
     WHERE NOT EXISTS (SELECT 1 FROM _m x WHERE x.db_id = d.id);
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '3. existing facilities NOT in the master list (left unchanged, see facility_sync_log where action = ''unmatched''): %', n;
END $$;

-- -----------------------------------------------------------------------------
-- 4. clean up, keys, checks
-- -----------------------------------------------------------------------------
DO $$
DECLARE
    n       bigint;
    r       record;
    seq     text;
    t       text;
    extra   text := '';
    fk_name text;
BEGIN
    -- subcounties that are empty, not in the master list and not used by a user area
    IF to_regclass('public.user_admin_areas') IS NOT NULL THEN
        extra := ' AND NOT EXISTS (SELECT 1 FROM public.user_admin_areas u WHERE u.subcounty_id = s.id)';
    END IF;
    EXECUTE 'DELETE FROM public.subcounties s
              WHERE s.id NOT IN (SELECT subcounty_id FROM _sc_map)
                AND NOT EXISTS (SELECT 1 FROM public.facilities f WHERE f.subcounty_id = s.id)' || extra;
    GET DIAGNOSTICS n = ROW_COUNT;
    RAISE NOTICE '4. empty subcounties that are not in the master list removed: %', n;

    -- sequences
    FOREACH t IN ARRAY ARRAY['regions', 'districts', 'subcounties', 'facilities'] LOOP
        seq := pg_get_serial_sequence('public.' || t, 'id');
        IF seq IS NOT NULL THEN
            EXECUTE format('SELECT setval(%L, GREATEST((SELECT max(id) FROM public.%I), 1))', seq, t);
        END IF;
    END LOOP;

    -- every master-list facility must now be in the right place
    SELECT count(*) INTO n
      FROM mf m
      LEFT JOIN public.facilities f ON f.uid = m.uid
      LEFT JOIN _sc_map sm ON sm.district = m.district AND sm.subcounty = m.subcounty
     WHERE f.id IS NULL OR f.subcounty_id IS DISTINCT FROM sm.subcounty_id OR f.name IS DISTINCT FROM m.name;
    IF n > 0 THEN
        RAISE EXCEPTION 'internal check failed: % master-list facilities are not in the right place', n;
    END IF;

    SELECT count(*) INTO n
      FROM (SELECT DISTINCT region, district FROM mf) x
      JOIN public.districts d ON d.name = x.district
      JOIN public.regions rg ON rg.id = d.region_id
     WHERE rg.name <> x.region;
    IF n > 0 THEN
        RAISE EXCEPTION 'internal check failed: % districts are in the wrong region', n;
    END IF;

    -- foreign keys that are missing
    IF NOT EXISTS (SELECT 1 FROM pg_constraint
                    WHERE conrelid = 'public.facilities'::regclass AND contype = 'f'
                      AND confrelid = 'public.subcounties'::regclass) THEN
        IF EXISTS (SELECT 1 FROM public.facilities f
                    WHERE NOT EXISTS (SELECT 1 FROM public.subcounties s WHERE s.id = f.subcounty_id)) THEN
            RAISE WARNING 'facilities.subcounty_id -> subcounties FK NOT added: some facilities point to unknown subcounties';
        ELSE
            ALTER TABLE public.facilities
                ADD CONSTRAINT facilities_subcounty_id_fkey
                FOREIGN KEY (subcounty_id) REFERENCES public.subcounties(id) ON DELETE CASCADE;
            RAISE NOTICE '4. FK facilities -> subcounties added';
        END IF;
    END IF;

    FOR r IN
        SELECT c.table_name
          FROM information_schema.columns c
          JOIN information_schema.tables tb
            ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
         WHERE c.table_schema = 'public' AND c.column_name = 'facility_id'
           AND c.table_name NOT IN ('facilities', 'facility_sync_log')
         ORDER BY c.table_name
    LOOP
        EXECUTE format(
            'SELECT count(*) FROM public.%I t WHERE t.facility_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.facilities f WHERE f.id = t.facility_id)', r.table_name)
          INTO n;
        IF n > 0 THEN
            RAISE WARNING '% rows in %.facility_id point to facilities that do not exist (left untouched, FK not added)', n, r.table_name;
        ELSIF NOT EXISTS (SELECT 1 FROM pg_constraint
                           WHERE conrelid = ('public.' || r.table_name)::regclass AND contype = 'f'
                             AND confrelid = 'public.facilities'::regclass) THEN
            fk_name := r.table_name || '_facility_id_fkey';
            EXECUTE format(
                'ALTER TABLE public.%I ADD CONSTRAINT %I FOREIGN KEY (facility_id) REFERENCES public.facilities(id)%s',
                r.table_name, fk_name,
                CASE WHEN r.table_name = 'user_admin_areas' THEN ' ON DELETE CASCADE' ELSE '' END);
            RAISE NOTICE '4. FK %.facility_id -> facilities added', r.table_name;
        END IF;
    END LOOP;

    RAISE NOTICE 'facilities after: % rows (% from the master list, % not in the list)',
        (SELECT count(*) FROM public.facilities),
        (SELECT count(*) FROM public.facilities WHERE uid IS NOT NULL),
        (SELECT count(*) FROM public.facilities WHERE uid IS NULL);
END $$;

\echo
\echo '=== Script finished without errors. The transaction is still OPEN. ==='
\echo '    -c "COMMIT"   saves everything;   -c "ROLLBACK" (or no -c) discards it.'
