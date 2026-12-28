-- Keep independent lineage for archive and trash. Moving an archived tree
-- through the bin must not overwrite the original archive operation.
ALTER TABLE public.issues
  ADD COLUMN archive_operation_id uuid,
  ADD COLUMN trash_operation_id uuid,
  ADD COLUMN purged_at timestamptz,
  ADD CONSTRAINT issues_purged_in_bin CHECK (purged_at IS NULL OR deleted_at IS NOT NULL);
CREATE INDEX issues_archive ON public.issues(tenant_id,project_id,archived_at DESC,id DESC)
  WHERE archived_at IS NOT NULL AND deleted_at IS NULL;
CREATE INDEX issues_trash ON public.issues(tenant_id,deleted_at,id)
  WHERE deleted_at IS NOT NULL AND purged_at IS NULL;

CREATE TABLE public.lifecycle_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  issue_id uuid NOT NULL,
  operation_id uuid NOT NULL,
  root_id uuid NOT NULL,
  previous_state text NOT NULL CHECK(previous_state IN ('ACTIVE','ARCHIVED','TRASH')),
  action text NOT NULL CHECK(action IN ('archive','unarchive','delete','restore')),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,operation_id,issue_id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,root_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX lifecycle_issue ON public.lifecycle_events(tenant_id,issue_id,occurred_at);
SELECT public.secure_tenant_table('public.lifecycle_events','SELECT, INSERT');
