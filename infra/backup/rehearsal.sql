-- Exact state at the named point in the disposable release database.
-- Only counters and public test metadata leave the test process. Comparing a
-- digest of the rows also detects a reordering or substitution at equal counts.
BEGIN READ ONLY;
SET LOCAL timezone TO 'UTC';
WITH inventory AS (
  SELECT jsonb_build_array(
    (SELECT jsonb_agg(t ORDER BY name) FROM public.schema_migrations t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.issues t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.issue_changes t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.audit_log t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.attachment_objects t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.attachments t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.memberships t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.project_members t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.deliveries t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.processed_events t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.event_journal t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.outbox_events t),
    (SELECT jsonb_agg(t ORDER BY id) FROM public.issue_purges t)
  ) AS rows
)
SELECT jsonb_build_object(
  'fingerprint', encode(sha256(convert_to(rows::text, 'UTF8')), 'hex'),
  'migrations', (SELECT count(*) FROM public.schema_migrations),
  'issue_version', (SELECT version FROM public.issues WHERE key = 'CHECK-1'),
  'expected_text', (SELECT description = 'Keep this change' FROM public.issues WHERE key = 'CHECK-1'),
  'history', (SELECT count(*) FROM public.issue_changes),
  'members', (SELECT count(*) FROM public.memberships WHERE state = 'ACTIVE'),
  'processed', (SELECT count(*) FROM public.processed_events),
  'position', (SELECT max(position) FROM public.event_journal),
  'external_attempts', (SELECT attempt FROM public.deliveries WHERE consumer = 'external-test' AND state = 'UNKNOWN'),
  'purges', (SELECT count(*) FROM public.issue_purges),
  'file', (SELECT jsonb_build_object(
    'key', object_key, 'version', storage_version, 'bytes', size_bytes, 'sha256', sha256
  ) FROM public.attachments a JOIN public.attachment_objects USING (tenant_id, object_key)
    WHERE a.state = 'READY' AND a.deleted_at IS NULL AND a.issue_id = (SELECT id FROM public.issues WHERE key = 'CHECK-1'))
)
FROM inventory;
ROLLBACK;
