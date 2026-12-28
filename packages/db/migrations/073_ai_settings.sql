-- A missing policy always means disabled. Deployment binding contains only a
-- fingerprint, never the service URL or its credential.
UPDATE public.tenant_features SET modules=array_append(modules,'AI'),
  version=version+1, updated_at=clock_timestamp()
WHERE profile='SCALE' AND NOT ('AI'=ANY(modules));

CREATE TABLE public.ai_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  enabled boolean NOT NULL DEFAULT false,
  deployment text CHECK (deployment ~ '^[0-9a-f]{64}$'),
  policy jsonb,
  updated_by uuid NOT NULL,
  UNIQUE (tenant_id),
  CHECK (NOT enabled OR (policy IS NOT NULL AND deployment IS NOT NULL)),
  CHECK (policy IS NULL OR jsonb_typeof(policy)='object'),
  FOREIGN KEY (tenant_id,updated_by) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.ai_settings','SELECT, INSERT, UPDATE');

CREATE TABLE public.ai_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  settings_id uuid NOT NULL,
  project_id uuid NOT NULL,
  UNIQUE (tenant_id,project_id),
  FOREIGN KEY (tenant_id,settings_id) REFERENCES public.ai_settings(tenant_id,id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.ai_projects','SELECT, INSERT, DELETE');
CREATE INDEX ai_settings_scope ON public.ai_projects(tenant_id,settings_id,project_id);
