CREATE TABLE public.saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  filter_id uuid,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK(kind IN ('LIST','CALENDAR','TIMELINE','SUMMARY')),
  visibility text NOT NULL CHECK(visibility IN ('PRIVATE','PROJECT')),
  layout jsonb NOT NULL CHECK(jsonb_typeof(layout)='object'),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,filter_id) REFERENCES public.filters(tenant_id,id) ON DELETE RESTRICT
);
CREATE INDEX view_project ON public.saved_views(tenant_id,project_id,name,id);
CREATE INDEX view_filter ON public.saved_views(tenant_id,filter_id) WHERE filter_id IS NOT NULL;
SELECT public.secure_tenant_table('public.saved_views');

CREATE INDEX issue_date_overlap ON public.issues(tenant_id,project_id,coalesce(due_date,start_date),coalesce(start_date,due_date))
  WHERE archived_at IS NULL AND deleted_at IS NULL;
