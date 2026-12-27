CREATE TABLE public.worklogs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  issue_id uuid NOT NULL,
  author_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  seconds bigint NOT NULL CHECK (seconds BETWEEN 1 AND 9007199254740991),
  note text CHECK (char_length(note) <= 30000),
  deleted_at timestamptz,
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,id)
);
CREATE INDEX worklogs_by_issue ON public.worklogs(tenant_id,issue_id,started_at DESC,id DESC)
  INCLUDE(seconds) WHERE deleted_at IS NULL;
CREATE INDEX worklogs_by_author ON public.worklogs(tenant_id,author_id,started_at,id) WHERE deleted_at IS NULL;
SELECT public.secure_tenant_table('public.worklogs','SELECT, INSERT, UPDATE');
