-- Keep W5 and portfolio imports in the same project-scoped namespace.
-- Jira's human-readable key can change while the internal numeric ID stays stable.
ALTER TABLE public.import_origins DROP CONSTRAINT import_origins_source_check;
ALTER TABLE public.import_origins ADD CONSTRAINT import_origins_source_check
  CHECK (source IN ('JIRA','TRELLO','ASANA','GITHUB','YOUTRACK','LINEAR','AZURE_DEVOPS'));

CREATE TABLE public.portfolio_work (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  source text NOT NULL CHECK (source IN ('JIRA','AZURE_DEVOPS')),
  connection_id uuid NOT NULL,
  external_id text NOT NULL,
  native_id text CHECK (length(btrim(native_id)) BETWEEN 1 AND 255),
  team_id uuid NOT NULL,
  UNIQUE (tenant_id,source,connection_id,external_id),
  UNIQUE (tenant_id,source,connection_id,native_id),
  FOREIGN KEY (tenant_id,source,connection_id,external_id)
    REFERENCES public.import_mappings(tenant_id,source,connection_id,external_id),
  FOREIGN KEY (tenant_id,team_id) REFERENCES public.teams(tenant_id,id)
);
SELECT public.secure_tenant_table('public.portfolio_work','SELECT, INSERT, UPDATE');
CREATE INDEX portfolio_work_by_team ON public.portfolio_work(tenant_id,team_id);
