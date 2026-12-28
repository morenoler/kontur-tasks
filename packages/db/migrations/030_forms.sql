-- A form actor can be recorded by the journal but has no login, active
-- membership or grants. It is never selected through project_access.
ALTER TABLE public.users ADD COLUMN form_service boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT form_service OR (state = 'DISABLED' AND password_hash = '!'));

CREATE TABLE public.form_policy (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  enabled boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id,id)
);
SELECT public.secure_tenant_table('public.form_policy','SELECT, INSERT, UPDATE');

CREATE TABLE public.forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  type_id uuid NOT NULL,
  mode text NOT NULL CHECK (mode IN ('CREATORS','MEMBERS','PUBLIC')),
  title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 120),
  questions jsonb NOT NULL CHECK(jsonb_typeof(questions)='array'),
  service_id uuid NOT NULL UNIQUE,
  current_revision_id uuid,
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY (tenant_id,type_id) REFERENCES public.issue_types(tenant_id,id),
  FOREIGN KEY (tenant_id,service_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX form_project_list ON public.forms(tenant_id,project_id,id);
SELECT public.secure_tenant_table('public.forms','SELECT, INSERT, UPDATE');

CREATE TABLE public.form_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version = 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  form_id uuid NOT NULL,
  schema jsonb NOT NULL CHECK(jsonb_typeof(schema)='object'),
  FOREIGN KEY (tenant_id,form_id) REFERENCES public.forms(tenant_id,id),
  UNIQUE (tenant_id,form_id,id),
  UNIQUE (tenant_id,id)
);
ALTER TABLE public.forms ADD FOREIGN KEY (tenant_id,id,current_revision_id)
  REFERENCES public.form_revisions(tenant_id,form_id,id);
SELECT public.secure_tenant_table('public.form_revisions','SELECT, INSERT');

-- The only lookup available before tenant selection. No join, result set of
-- at most one binding. Removing the binding and disabling a link are atomic.
CREATE TABLE public.form_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version = 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  form_id uuid NOT NULL,
  revision_id uuid NOT NULL,
  token_digest text NOT NULL CHECK(token_digest ~ '^[a-f0-9]{64}$'),
  FOREIGN KEY (tenant_id,form_id,revision_id) REFERENCES public.form_revisions(tenant_id,form_id,id),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,form_id)
);
SELECT public.secure_tenant_table('public.form_routes','SELECT, INSERT, DELETE');
CREATE FUNCTION public.resolve_form_route(organization uuid, form uuid, digest text)
RETURNS uuid LANGUAGE sql SECURITY DEFINER STABLE SET search_path = pg_catalog
AS $$
  SELECT revision_id FROM public.form_routes
    WHERE tenant_id=organization AND form_id=form AND token_digest=digest
$$;
REVOKE ALL ON FUNCTION public.resolve_form_route(uuid,uuid,text) FROM PUBLIC;
DO $grant$
BEGIN
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.resolve_form_route(uuid,uuid,text) TO %I',
    current_setting('kontur.migration_role'));
END $grant$;

CREATE TABLE public.form_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version = 1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  revision_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  submitter_id uuid,
  receipt uuid NOT NULL DEFAULT gen_random_uuid(),
  FOREIGN KEY (tenant_id,revision_id) REFERENCES public.form_revisions(tenant_id,id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,submitter_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE (tenant_id,receipt),
  UNIQUE (tenant_id,issue_id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX form_responses ON public.form_submissions(tenant_id,revision_id,created_at);
SELECT public.secure_tenant_table('public.form_submissions','SELECT, INSERT');

CREATE TABLE public.form_windows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  form_id uuid NOT NULL,
  address_digest text NOT NULL CHECK(address_digest ~ '^[a-f0-9]{64}$'),
  samples timestamptz[] NOT NULL DEFAULT '{}' CHECK(cardinality(samples)<=50),
  FOREIGN KEY (tenant_id,form_id) REFERENCES public.forms(tenant_id,id),
  UNIQUE (tenant_id,form_id,address_digest),
  UNIQUE (tenant_id,id)
);
CREATE INDEX form_expired_windows ON public.form_windows(tenant_id,updated_at);
SELECT public.secure_tenant_table('public.form_windows');
