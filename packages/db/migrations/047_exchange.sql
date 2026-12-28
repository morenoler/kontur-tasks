-- A file origin identifies one source account or workspace inside a project.
-- Re-use it across exports to make external IDs stable without network access.
CREATE TABLE public.import_origins (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  source text NOT NULL CHECK (source IN ('JIRA','TRELLO','ASANA','GITHUB','YOUTRACK','LINEAR')),
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 128),
  UNIQUE (tenant_id,source,id),
  UNIQUE (tenant_id,project_id,source,name),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.import_origins','SELECT, INSERT');

CREATE TABLE public.import_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  source text NOT NULL,
  connection_id uuid NOT NULL,
  external_id text NOT NULL CHECK(length(btrim(external_id)) BETWEEN 1 AND 255),
  issue_id uuid,
  UNIQUE (tenant_id,source,connection_id,external_id),
  UNIQUE (tenant_id,issue_id),
  FOREIGN KEY(tenant_id,source,connection_id) REFERENCES public.import_origins(tenant_id,source,id),
  -- The identifier stays reserved even after irreversible deletion.
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id) ON DELETE SET NULL (issue_id)
);
SELECT public.secure_tenant_table('public.import_mappings','SELECT, INSERT');

CREATE TABLE public.sheet_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  owner_id uuid NOT NULL,
  job_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  spreadsheet_id text NOT NULL CHECK(length(spreadsheet_id) BETWEEN 1 AND 160),
  range_name text NOT NULL CHECK(length(range_name) BETWEEN 1 AND 255),
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'PREVIEW' CHECK(state IN ('PREVIEW','QUEUED','SENT','CANCELLED')),
  event_id uuid,
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,event_id) REFERENCES public.outbox_events(tenant_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  FOREIGN KEY(tenant_id,job_id) REFERENCES public.jobs(tenant_id,id)
);
CREATE INDEX sheet_exports ON public.sheet_previews(tenant_id,owner_id,job_id);
CREATE INDEX sheet_expiry ON public.sheet_previews(tenant_id,expires_at) WHERE state='PREVIEW';
SELECT public.secure_tenant_table('public.sheet_previews');
