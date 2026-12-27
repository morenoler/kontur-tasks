ALTER TABLE public.projects
  ADD COLUMN default_assignee_id uuid,
  ADD FOREIGN KEY (tenant_id, default_assignee_id) REFERENCES public.memberships (tenant_id, user_id);

CREATE TABLE public.components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  name text COLLATE pg_catalog."pg_c_utf8" NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 120),
  lead_id uuid,
  auto_assign boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY (tenant_id,lead_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,project_id,id),
  UNIQUE(tenant_id,id)
);
CREATE UNIQUE INDEX component_names ON public.components(tenant_id,project_id,lower(name));
CREATE INDEX component_pages ON public.components(tenant_id,project_id,name,id);
SELECT public.secure_tenant_table('public.components','SELECT, INSERT, UPDATE');

CREATE TABLE public.issue_components (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  component_id uuid NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  FOREIGN KEY (tenant_id,project_id,issue_id) REFERENCES public.issues(tenant_id,project_id,id),
  FOREIGN KEY (tenant_id,project_id,component_id) REFERENCES public.components(tenant_id,project_id,id),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,issue_id,component_id),
  UNIQUE(tenant_id,issue_id,position)
);
CREATE INDEX component_issues ON public.issue_components(tenant_id,project_id,component_id,issue_id);
SELECT public.secure_tenant_table('public.issue_components','SELECT, INSERT, DELETE');
