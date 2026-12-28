-- One visible issue may be present in several widget segments. The
-- membership of each individual segment remains a mathematical set.
ALTER TABLE public.report_run_items
  DROP CONSTRAINT report_run_items_segment_check,
  DROP CONSTRAINT report_run_items_tenant_id_run_id_series_id_issue_id_key,
  ADD CONSTRAINT report_segment CHECK (segment ~ '^(DONE|REMAINING|REMOVED|ALL|OPEN|RESOLVED|CONTROL|G[0-9]{1,6})$'),
  ADD CONSTRAINT report_unique_member UNIQUE (tenant_id, run_id, series_id, issue_id, segment);

CREATE TABLE public.dashboards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  owner_id uuid NOT NULL,
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  name text NOT NULL CHECK (name=btrim(name) AND length(name) BETWEEN 1 AND 160),
  project_id uuid,
  is_default boolean NOT NULL DEFAULT false,
  visibility text NOT NULL CHECK(visibility IN ('PRIVATE','SHARED','PROJECT')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((visibility='PROJECT') = (project_id IS NOT NULL)),
  CHECK (NOT is_default OR visibility='PROJECT'),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE UNIQUE INDEX one_default_dashboard ON public.dashboards(tenant_id,project_id) WHERE is_default;
CREATE INDEX dashboard_owners ON public.dashboards(tenant_id,owner_id,id);

CREATE TABLE public.dashboard_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  dashboard_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('VIEW','EDIT')),
  FOREIGN KEY(tenant_id,subject_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,dashboard_id) REFERENCES public.dashboards(tenant_id,id) ON DELETE CASCADE,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,dashboard_id,subject_id)
);
CREATE INDEX dashboard_subjects ON public.dashboard_grants(tenant_id,subject_id,dashboard_id);

CREATE TABLE public.dashboard_widgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  dashboard_id uuid NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  type text NOT NULL CHECK(type IN ('NUMBER','TABLE','ACTIVITY','BAR','LINE','PIE','MATRIX')),
  source_type text NOT NULL CHECK(source_type IN ('PROJECT','FILTER','BOARD')),
  source_id uuid NOT NULL,
  metric text NOT NULL CHECK (metric IN ('COUNT','SUM_POINTS','SUM_REMAINING','SUM_ORIGINAL')),
  group_fields text[] NOT NULL CHECK (cardinality(group_fields)<=2),
  filter_jql text CHECK (length(filter_jql) BETWEEN 1 AND 8192),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings)='object'),
  position smallint NOT NULL CHECK (position BETWEEN 0 AND 23),
  width smallint NOT NULL CHECK (width BETWEEN 1 AND 12),
  height smallint NOT NULL CHECK (height BETWEEN 1 AND 8),
  FOREIGN KEY(tenant_id,dashboard_id) REFERENCES public.dashboards(tenant_id,id) ON DELETE CASCADE,
  UNIQUE (tenant_id,id), UNIQUE (tenant_id,dashboard_id,position)
);

-- Install the same initial PROJECT layout for existing and future projects.
-- The caller is the table owner on upgrade, the scoped app role on insert.
CREATE FUNCTION public.install_project_dashboard(org uuid, project uuid, principal uuid) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE panel uuid;
BEGIN
  INSERT INTO public.dashboards(tenant_id,owner_id,name,project_id,visibility,is_default)
    VALUES(org,principal,'Обзор проекта',project,'PROJECT',true)
    RETURNING id INTO panel;
  INSERT INTO public.dashboard_widgets(tenant_id,dashboard_id,title,type,source_type,source_id,metric,group_fields,settings,position,width,height)
    VALUES
    (org,panel,'Статусы','PIE','PROJECT',project,'COUNT','{STATUS}','{"period":"ALL","days":30}',0,4,2),
    (org,panel,'Просрочено','NUMBER','PROJECT',project,'COUNT','{}','{"period":"ALL","days":30,"overdue":true}',1,4,2),
    (org,panel,'Исполнители','BAR','PROJECT',project,'COUNT','{ASSIGNEE}','{"period":"ALL","days":30}',2,4,2);
END $fn$;
REVOKE ALL ON FUNCTION public.install_project_dashboard(uuid,uuid,uuid) FROM PUBLIC;
DO $$ BEGIN
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.install_project_dashboard(uuid,uuid,uuid) TO %I',current_setting('kontur.migration_role'));
END $$;
SELECT public.install_project_dashboard(m.tenant_id,m.project_id,m.user_id)
FROM (SELECT DISTINCT ON (tenant_id,project_id) tenant_id,project_id,user_id
  FROM public.project_access ORDER BY tenant_id,project_id,(role='project_admin') DESC,(role='member') DESC,user_id) m;
SELECT public.secure_tenant_table('public.dashboards');
SELECT public.secure_tenant_table('public.dashboard_grants','SELECT, INSERT, DELETE');
SELECT public.secure_tenant_table('public.dashboard_widgets','SELECT, INSERT, DELETE');
