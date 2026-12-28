-- Only the issuing member can drill into a calculation. Store identifiers,
-- never issue summaries or the text of private filter expressions.
CREATE TABLE public.report_runs (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  actor_id uuid NOT NULL,
  source_type text NOT NULL CHECK(source_type IN ('SPRINT','BOARD','PROJECT','FILTER')),
  source_id uuid NOT NULL,
  parameters jsonb NOT NULL,
  snapshot_at timestamptz NOT NULL,
  permission_revision bigint NOT NULL,
  expires_at timestamptz NOT NULL,
  CHECK(expires_at>snapshot_at),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,id)
);
CREATE INDEX report_run_expiry ON public.report_runs(tenant_id,expires_at,id);
SELECT public.secure_tenant_table('public.report_runs');

CREATE TABLE public.report_run_items (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  run_id uuid NOT NULL,
  series_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  segment text NOT NULL CHECK(segment IN ('DONE','REMAINING','REMOVED')),
  FOREIGN KEY(tenant_id,run_id) REFERENCES public.report_runs(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  UNIQUE(tenant_id,run_id,series_id,issue_id),
  UNIQUE(tenant_id,id)
);
CREATE INDEX run_segment ON public.report_run_items(tenant_id,run_id,segment,issue_id);
SELECT public.secure_tenant_table('public.report_run_items','SELECT, INSERT, DELETE');
