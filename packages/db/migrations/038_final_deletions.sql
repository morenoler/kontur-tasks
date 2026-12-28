-- A fresh tenant with the same public UUID must never be accepted as the
-- source of a deletion journal during recovery.
ALTER TABLE public.tenants ADD COLUMN purge_scope uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN purge_count bigint NOT NULL DEFAULT 0 CHECK(purge_count>=0);
ALTER TABLE public.issues
  ALTER COLUMN creator_id DROP NOT NULL,
  ALTER COLUMN reporter_id DROP NOT NULL,
  ADD CONSTRAINT issues_live_people CHECK (
    (purged_at IS NULL AND creator_id IS NOT NULL AND reporter_id IS NOT NULL)
    OR (purged_at IS NOT NULL AND creator_id IS NULL AND reporter_id IS NULL AND assignee_id IS NULL
        AND summary='—' AND description='' AND parent_id IS NULL AND security_level_id IS NULL)
  );
ALTER TABLE public.attachment_objects ADD COLUMN retained_bytes integer CHECK (retained_bytes>0);
ALTER TABLE public.release_snapshots DROP CONSTRAINT release_snapshots_items_check,
  ADD CONSTRAINT snapshot_array CHECK (jsonb_typeof(items)='array');

CREATE TABLE public.issue_purges (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  occurred_at timestamptz NOT NULL,
  ordinal bigint NOT NULL CHECK (ordinal>0),
  UNIQUE (tenant_id,ordinal),
  reserved_keys text[] NOT NULL CHECK(cardinality(reserved_keys)>0),
  UNIQUE (tenant_id,id)
);
CREATE INDEX deletion_stream ON public.issue_purges(tenant_id,occurred_at,id);
SELECT public.secure_tenant_table('public.issue_purges','SELECT');

CREATE TABLE public.purged_transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  occurred_at timestamptz NOT NULL,
  from_status_id uuid NOT NULL,
  to_status_id uuid NOT NULL,
  UNIQUE (tenant_id,id)
);
SELECT public.secure_tenant_table('public.purged_transitions','SELECT');

CREATE FUNCTION public.protect_erased_issue() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.purged_at IS NOT NULL OR (NEW.purged_at IS NOT NULL AND NOT EXISTS (
    SELECT FROM pg_class WHERE oid=TG_RELID AND relowner=current_user::regrole
  )) THEN
    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='ISSUE_ERASED';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.protect_erased_issue() FROM PUBLIC;
CREATE TRIGGER protect_erased_issue BEFORE UPDATE ON public.issues
FOR EACH ROW EXECUTE FUNCTION public.protect_erased_issue();

-- Only the migration owner can replay a deletion against an older snapshot.
-- The worker entry point below cannot supply an arbitrary id, clock or tenant.
CREATE FUNCTION public.apply_issue_purge(org uuid, victim uuid, stamp timestamptz, aliases text[])
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE related uuid[]; original text; alias_key text; next_ordinal bigint;
BEGIN
  PERFORM id FROM public.tenants WHERE id=org FOR NO KEY UPDATE;
  IF EXISTS (SELECT FROM public.issue_purges WHERE tenant_id=org AND id=victim) THEN RETURN; END IF;
  UPDATE public.tenants SET purge_count=purge_count+1 WHERE id=org RETURNING purge_count INTO next_ordinal;
  INSERT INTO public.issue_purges(tenant_id,id,occurred_at,reserved_keys,ordinal)
    VALUES(org,victim,stamp,aliases,next_ordinal);

  -- Keys allocated after the snapshot stay unavailable, including move aliases.
  FOREACH alias_key IN ARRAY aliases LOOP
    IF EXISTS(SELECT FROM public.issue_keys k WHERE k.tenant_id=org AND k.key=alias_key
       AND k.issue_id IS DISTINCT FROM victim) THEN
      RAISE EXCEPTION 'PURGE_KEY_CONFLICT';
    END IF;
    INSERT INTO public.issue_keys(tenant_id,key,issue_id,is_current)
      VALUES(org,alias_key,NULL,false) ON CONFLICT(tenant_id,key) DO NOTHING;
    UPDATE public.projects SET next_number=split_part(alias_key,'-',2)::bigint+1
     WHERE tenant_id=org AND key=split_part(alias_key,'-',1)
       AND next_number<=split_part(alias_key,'-',2)::bigint;
  END LOOP;
  SELECT key INTO original FROM public.issues WHERE tenant_id=org AND id=victim FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT (original=ANY(aliases)) THEN RAISE EXCEPTION 'PURGE_KEY_MISMATCH'; END IF;

  SELECT array_agg(r.id) INTO related FROM (
    SELECT victim AS id
    UNION ALL SELECT id FROM public.comments WHERE tenant_id=org AND issue_id=victim
    UNION ALL SELECT id FROM public.worklogs WHERE tenant_id=org AND issue_id=victim
    UNION ALL SELECT id FROM public.approvals WHERE tenant_id=org AND issue_id=victim
    UNION ALL SELECT id FROM public.attachments WHERE tenant_id=org AND issue_id=victim
    UNION ALL SELECT id FROM public.form_submissions WHERE tenant_id=org AND issue_id=victim
    UNION ALL SELECT id FROM public.notifications WHERE tenant_id=org AND issue_id=victim
  ) r;

  INSERT INTO public.purged_transitions(tenant_id,occurred_at,from_status_id,to_status_id)
    SELECT org,occurred_at,(before_data->>'status_id')::uuid,(after_data->>'status_id')::uuid
    FROM public.issue_changes WHERE tenant_id=org AND issue_id=victim AND kind='issue.transitioned'
      AND before_data->>'status_id' IS NOT NULL AND after_data->>'status_id' IS NOT NULL;
  DELETE FROM public.issue_changes WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.lifecycle_events WHERE tenant_id=org AND issue_id=victim;
  UPDATE public.audit_log SET actor_id=NULL,subject_id=NULL,changes='{}',trace_id='erased'
    WHERE tenant_id=org AND (target_id=ANY(related) OR strpos(changes::text,victim::text)>0);
  UPDATE public.outbox_events SET actor_id=NULL,payload='{}'
    WHERE tenant_id=org AND (aggregate_id=ANY(related) OR payload->>'issue_id'=victim::text);
  DELETE FROM public.idempotency_records WHERE tenant_id=org AND expires_at<=clock_timestamp();
  -- Keep the fingerprint so a retry cannot re-create a removed issue.
  UPDATE public.idempotency_records c SET response_body=NULL,response_headers=NULL,access_revision=NULL
    WHERE tenant_id=org AND EXISTS (SELECT FROM unnest(related) ref
      WHERE strpos(c.path,ref::text)>0 OR strpos(c.response_body::text,ref::text)>0);

  DELETE FROM public.notifications WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.comment_drafts WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.approval_voters WHERE tenant_id=org AND approval_id IN (
    SELECT id FROM public.approvals WHERE tenant_id=org AND issue_id=victim);
  DELETE FROM public.approvals WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.form_submissions WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.worklogs WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.issue_watchers WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.issue_votes WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.issue_labels WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.issue_field_values WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.issue_components WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.issue_links WHERE tenant_id=org AND (source_id=victim OR target_id=victim);
  DELETE FROM public.issue_releases WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.favorites WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.recent_items WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.board_ranks WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.workflow_migration_items WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.export_items WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.report_run_items WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.sprint_events WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.sprint_memberships WHERE tenant_id=org AND issue_id=victim;
  UPDATE public.filter_digests SET issue_ids=array_remove(issue_ids,victim)
    WHERE tenant_id=org AND victim=ANY(issue_ids);
  UPDATE public.release_snapshots s SET
    items=(SELECT coalesce(jsonb_agg(j.value ORDER BY j.n),'[]') FROM jsonb_array_elements(s.items)
      WITH ORDINALITY j(value,n) WHERE j.value->>'id'<>victim::text),
    warnings=(SELECT coalesce(jsonb_agg(j.value ORDER BY j.n),'[]') FROM jsonb_array_elements(s.warnings)
      WITH ORDINALITY j(value,n) WHERE strpos(j.value::text,victim::text)=0),
    decision=decision-'reason'
    WHERE tenant_id=org AND (strpos(items::text,victim::text)>0 OR strpos(warnings::text,victim::text)>0);

  -- Serialize with new clone references, the scanner and retention leases.
  PERFORM o.id FROM public.attachment_objects o WHERE o.tenant_id=org AND o.object_key IN
    (SELECT object_key FROM public.attachments WHERE tenant_id=org AND issue_id=victim)
    ORDER BY o.id FOR UPDATE;
  UPDATE public.attachment_objects o SET retained_bytes=f.size_bytes,action='PURGE',
    upload_key=NULL,upload_fingerprint=NULL,attempt=0,next_at=clock_timestamp(),version=o.version+1
    FROM (SELECT object_key,max(size_bytes) AS size_bytes FROM public.attachments
      WHERE tenant_id=org AND issue_id=victim AND object_key IS NOT NULL GROUP BY object_key) f
    WHERE o.tenant_id=org AND o.object_key=f.object_key AND o.purged_at IS NULL
      AND NOT EXISTS(SELECT FROM public.attachments a WHERE a.tenant_id=org AND a.object_key=o.object_key
        AND a.issue_id<>victim AND a.deleted_at IS NULL AND a.state<>'REJECTED');
  DELETE FROM public.attachments WHERE tenant_id=org AND issue_id=victim;
  DELETE FROM public.comments WHERE tenant_id=org AND issue_id=victim;

  UPDATE public.issues SET version=version+1,updated_at=clock_timestamp(),
    summary='—',description='',creator_id=NULL,reporter_id=NULL,assignee_id=NULL,
    security_level_id=NULL,parent_id=NULL,resolution_id=NULL,resolved_at=NULL,flagged=false,
    start_date=NULL,due_date=NULL,points=NULL,original_seconds=NULL,remaining_seconds=NULL,
    archive_operation_id=NULL,trash_operation_id=NULL,archived_at=NULL,
    deleted_at=coalesce(deleted_at,stamp),purged_at=stamp WHERE tenant_id=org AND id=victim;
  UPDATE public.tenants SET access_revision=access_revision+1 WHERE id=org;
  INSERT INTO public.audit_log(tenant_id,action,target_type,target_id,outcome,trace_id)
    VALUES(org,'issue.purged','issue',victim,'SUCCESS','erased');
END $$;
REVOKE ALL ON FUNCTION public.apply_issue_purge(uuid,uuid,timestamptz,text[]) FROM PUBLIC;

CREATE FUNCTION public.purge_next_issue() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  org uuid:=public.current_tenant_id();
  victim uuid; batch uuid; stamp timestamptz:=clock_timestamp();
  item record; total integer:=0;
BEGIN
  IF org IS NULL OR NOT EXISTS (SELECT FROM public.issues WHERE tenant_id=org AND purged_at IS NULL
     AND deleted_at<=stamp-interval '720 hours') THEN RETURN 0; END IF;
  PERFORM id FROM public.tenants WHERE id=org AND state='ACTIVE' FOR NO KEY UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 0; END IF;
  SELECT id,trash_operation_id INTO victim,batch FROM public.issues
    WHERE tenant_id=org AND purged_at IS NULL AND deleted_at<=stamp-interval '720 hours'
    ORDER BY deleted_at,id LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  FOR item IN SELECT id FROM public.issues WHERE tenant_id=org AND purged_at IS NULL
    AND (id=victim OR trash_operation_id=batch) AND deleted_at<=stamp-interval '720 hours'
    ORDER BY id FOR UPDATE
  LOOP
    PERFORM public.apply_issue_purge(org,item.id,stamp,
      ARRAY(SELECT key FROM public.issue_keys WHERE tenant_id=org AND issue_id=item.id ORDER BY key));
    total:=total+1;
  END LOOP;
  RETURN total;
END $$;
REVOKE ALL ON FUNCTION public.purge_next_issue() FROM PUBLIC;
DO $grant$
BEGIN
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.purge_next_issue() TO %I',
    current_setting('kontur.migration_role'));
END $grant$;
