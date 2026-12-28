CREATE TABLE public.releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  name text COLLATE pg_catalog."pg_c_utf8" NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description)<=4000),
  start_date date,
  target_date date,
  state text NOT NULL DEFAULT 'PLANNED' CHECK (state IN ('PLANNED','RELEASED')),
  released_at timestamptz,
  archived_at timestamptz,
  deleted_at timestamptz,
  merged_into_id uuid,
  CHECK (start_date<=target_date),
  CHECK ((state='RELEASED')=(released_at IS NOT NULL)),
  CHECK (deleted_at IS NULL OR (archived_at IS NULL AND state='PLANNED')),
  CHECK (merged_into_id IS NULL OR (deleted_at IS NOT NULL AND merged_into_id<>id)),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,project_id,id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY (tenant_id,project_id,merged_into_id) REFERENCES public.releases(tenant_id,project_id,id)
);
CREATE UNIQUE INDEX release_names ON public.releases(tenant_id,project_id,lower(btrim(name))) WHERE deleted_at IS NULL;
CREATE INDEX release_catalog ON public.releases(tenant_id,project_id,name,id) WHERE deleted_at IS NULL;
CREATE INDEX release_merges ON public.releases(tenant_id,merged_into_id) WHERE merged_into_id IS NOT NULL;
SELECT public.secure_tenant_table('public.releases','SELECT, INSERT, UPDATE');

CREATE TABLE public.issue_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  release_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('FIX','AFFECTS')),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,issue_id,release_id,kind),
  FOREIGN KEY (tenant_id,project_id,issue_id) REFERENCES public.issues(tenant_id,project_id,id),
  FOREIGN KEY (tenant_id,project_id,release_id) REFERENCES public.releases(tenant_id,project_id,id)
);
CREATE INDEX release_issues ON public.issue_releases(tenant_id,release_id,kind,issue_id);
SELECT public.secure_tenant_table('public.issue_releases','SELECT, INSERT, DELETE');

CREATE TABLE public.release_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  release_id uuid NOT NULL,
  items jsonb NOT NULL CHECK(jsonb_array_length(items)>0),
  warnings jsonb NOT NULL CHECK(jsonb_typeof(warnings)='array'),
  decision jsonb NOT NULL CHECK(jsonb_typeof(decision)='object'),
  actor_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,release_id),
  FOREIGN KEY (tenant_id,release_id) REFERENCES public.releases(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.release_snapshots','SELECT, INSERT');

-- The release module only reads plan dependencies. The scenario module
-- owns creation and replacement of these links.
CREATE TABLE public.plan_releases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  scenario_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  target_date date,
  UNIQUE(tenant_id,id)
);
SELECT public.secure_tenant_table('public.plan_releases','SELECT');
CREATE TABLE public.plan_release_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  plan_release_id uuid NOT NULL,
  release_id uuid NOT NULL,
  FOREIGN KEY (tenant_id,plan_release_id) REFERENCES public.plan_releases(tenant_id,id),
  FOREIGN KEY (tenant_id,release_id) REFERENCES public.releases(tenant_id,id),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,plan_release_id,release_id)
);
CREATE INDEX release_plans ON public.plan_release_members(tenant_id,release_id);
SELECT public.secure_tenant_table('public.plan_release_members','SELECT');
