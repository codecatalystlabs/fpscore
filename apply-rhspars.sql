-- Apply RH SPARS schema + questions + tool roles in one go
-- Usage: psql -d fpscore -f apply-rhspars.sql

\i schema-rhspars.sql
\i migration-rhspars-tool-update-2026-11-26.sql
\i seed-rhspars-questions.sql
\i seed-tool-roles.sql
