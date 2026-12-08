-- Debezium side of the event-driven lab, applied to activity_db (and the notification_db database).
-- Idempotent: safe to run again at any time, for example after Flyway V5 (registration_domain_outbox)
-- has been applied. Run by scripts/events-up.sh, which prepends the psql variable
--     \set dbz_pw '<generated password>'
-- from the git-ignored deploy/event-driven/.env.events. The password never appears in this file.
--
-- Replication slots (dbz_cache_slot, dbz_outbox_slot) are NOT created here: each connector creates its own
-- slot on first start (slot.name in the connector config).  This script never drops a slot.
\set ON_ERROR_STOP on
SET client_min_messages = notice;

-- 1. The CDC role: LOGIN + REPLICATION, SELECT on the two captured tables only (Debezium needs SELECT for
--    the initial snapshot of group_events and for table metadata; it never writes).
--
--    SECURITY NOTE (local lab only). The REPLICATION attribute lets this role create ANY logical replication
--    slot, not just the two the connectors use, and the test_decoding plugin ignores publications, so a
--    holder of the password could stream every change of every table of the database. That is acceptable
--    ONLY in the isolated local lab (loopback / private compose network, throw-away password). A production
--    deployment must restrict it: pg_hba.conf entries limited to the connector's address and the
--    replication pseudo-database, a dedicated network, and slot / plugin controls (pgoutput only, a fixed
--    slot name, max_replication_slots, monitoring of pg_replication_slots).
SELECT format('CREATE ROLE debezium LOGIN REPLICATION PASSWORD %L', :'dbz_pw')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'debezium') \gexec
SELECT format('ALTER ROLE debezium WITH LOGIN REPLICATION NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD %L', :'dbz_pw') \gexec

GRANT CONNECT ON DATABASE activity_db TO debezium;
GRANT USAGE ON SCHEMA public TO debezium;
-- Column-level least privilege: only the columns the connector includes (column.include.list in
-- connectors/otc-cache-cdc.json). organizer_subject, trail_id and the free text are NOT readable by this role,
-- not even by the snapshot. Any earlier table-level grant is revoked first (idempotent; a REVOKE of a privilege
-- that is not held is a no-op), then the column grant is (re)applied.
REVOKE ALL PRIVILEGES ON public.group_events FROM debezium;
GRANT SELECT (id, revision, status, seats_taken, capacity, updated_at) ON public.group_events TO debezium;

-- 2. group_events: REPLICA IDENTITY FULL so an UPDATE record carries the old row (the cache consumer compares
--    revisions). Flyway V5 does the same; this makes the script independent of the application version.
--    The ALTER takes a brief lock, so it only runs when the setting is not already FULL.
DO $$
BEGIN
  IF (SELECT relreplident FROM pg_class WHERE oid = 'public.group_events'::regclass) <> 'f' THEN
    EXECUTE 'ALTER TABLE public.group_events REPLICA IDENTITY FULL';
    RAISE NOTICE 'group_events: REPLICA IDENTITY set to FULL';
  END IF;
END $$;

-- 3. Pipeline A publication: group_events only (inserts, updates, deletes; no TRUNCATE).
--    A column list cannot be used: with REPLICA IDENTITY FULL PostgreSQL requires all columns in it. The connector
--    drops organizer_subject, trail_id and the free text client-side (column.include.list) before anything
--    reaches Kafka.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'dbz_cache_pub') THEN
    EXECUTE 'CREATE PUBLICATION dbz_cache_pub FOR TABLE public.group_events WITH (publish = ''insert, update, delete'')';
    RAISE NOTICE 'publication dbz_cache_pub created';
  ELSE
    EXECUTE 'ALTER PUBLICATION dbz_cache_pub SET TABLE public.group_events';
    EXECUTE 'ALTER PUBLICATION dbz_cache_pub SET (publish = ''insert, update, delete'')';
  END IF;
END $$;

-- 4. Pipeline B (domain outbox). The table is created by Flyway V5 when an activity-service image that contains
--    V5 starts; until then this part is skipped and the script prints a message. Run it again later.
--    The publication publishes INSERT only: the table is append-only, and the retention cleanup (DELETE) must
--    not reach Debezium at all (it would be ignored by the router anyway).
DO $$
BEGIN
  IF to_regclass('public.registration_domain_outbox') IS NULL THEN
    RAISE NOTICE 'SKIPPED: public.registration_domain_outbox does not exist yet (Flyway V5 not applied). Re-run this script after the activity-service image with V5 has started.';
  ELSE
    -- Table-level on purpose: every column of the outbox is part of the domain event.
    EXECUTE 'GRANT SELECT ON public.registration_domain_outbox TO debezium';
    IF NOT EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'dbz_outbox_pub') THEN
      EXECUTE 'CREATE PUBLICATION dbz_outbox_pub FOR TABLE public.registration_domain_outbox WITH (publish = ''insert'')';
      RAISE NOTICE 'publication dbz_outbox_pub created';
    ELSE
      EXECUTE 'ALTER PUBLICATION dbz_outbox_pub SET TABLE public.registration_domain_outbox';
      EXECUTE 'ALTER PUBLICATION dbz_outbox_pub SET (publish = ''insert'')';
    END IF;
  END IF;
END $$;

-- 5. The downstream consumer's database (the demo user owns it; Flyway of notification-service fills it).
--    Never recreated: CREATE DATABASE only when it is missing.
SELECT 'CREATE DATABASE notification_db'
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'notification_db') \gexec
