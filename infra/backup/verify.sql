-- Run as the restore owner using psql -v app_role=kontur_app -f infra/backup/verify.sql
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SELECT current_database(), has_database_privilege(:'app_role',current_database(),'CONNECT') AS application_can_connect;
SELECT name, checksum FROM public.schema_migrations ORDER BY name;
SELECT count(*) AS history_entries FROM public.issue_changes;
SELECT count(*) AS audit_entries FROM public.audit_log;
SELECT state, count(*) FROM public.memberships GROUP BY state ORDER BY state;
SELECT role, state, count(*) FROM public.project_members GROUP BY role, state ORDER BY role, state;
SELECT consumer, state, count(*), max(attempt) FROM public.deliveries GROUP BY consumer, state ORDER BY consumer, state;
SELECT consumer, count(*) FROM public.processed_events GROUP BY consumer ORDER BY consumer;
SELECT tenant_id, max(position) FROM public.event_journal GROUP BY tenant_id ORDER BY tenant_id;
SELECT count(*) AS queued_invitations FROM public.invitations
 WHERE mail_sent_at IS NULL AND accepted_at IS NULL AND revoked_at IS NULL;
SELECT count(*) AS queued_resets FROM public.auth_tokens
 WHERE mail_sent_at IS NULL AND revoked_at IS NULL AND purpose='reset';
SELECT count(*) AS soft_deleted_issues FROM public.issues WHERE deleted_at IS NOT NULL;
ROLLBACK;
