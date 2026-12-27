-- Project configuration and standard workflow. Catalog entries are tenant-scoped.
CREATE TABLE public.issue_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  level smallint NOT NULL,
  parent_levels smallint[] NOT NULL DEFAULT '{}',
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  name_en text NOT NULL CHECK (btrim(name_en) <> ''),
  position integer NOT NULL CHECK (position >= 0),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.issue_types', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.priorities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  name_en text NOT NULL CHECK (btrim(name_en) <> ''),
  position integer NOT NULL CHECK (position >= 0),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.priorities', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.resolutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  name_en text NOT NULL CHECK (btrim(name_en) <> ''),
  position integer NOT NULL CHECK (position >= 0),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.resolutions', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.statuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  category text NOT NULL CHECK (category IN ('TODO','IN_PROGRESS','DONE')),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
  name text NOT NULL CHECK (btrim(name) <> ''),
  name_en text NOT NULL CHECK (btrim(name_en) <> ''),
  position integer NOT NULL CHECK (position >= 0),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.statuses', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.workflows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  code text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]*$'),
  name text NOT NULL,
  name_en text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.workflows', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.workflow_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  workflow_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  state text NOT NULL CHECK (state IN ('DRAFT','PUBLISHED','RETIRED')),
  initial_status_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, workflow_id) REFERENCES public.workflows(tenant_id, id),
  FOREIGN KEY (tenant_id, initial_status_id) REFERENCES public.statuses(tenant_id, id),
  UNIQUE (tenant_id, workflow_id, revision),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX workflow_current ON public.workflow_versions(tenant_id, workflow_id) WHERE state = 'PUBLISHED';
SELECT public.secure_tenant_table('public.workflow_versions', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.transitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  workflow_version_id uuid NOT NULL,
  code text NOT NULL,
  name text NOT NULL,
  name_en text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  from_status_id uuid NOT NULL,
  to_status_id uuid NOT NULL,
  conditions jsonb NOT NULL DEFAULT '{"version":1,"all":[]}',
  validators jsonb NOT NULL DEFAULT '{"version":1,"items":[]}',
  form jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(form) = 'object'),
  actions jsonb NOT NULL DEFAULT '{"version":1,"items":[]}',
  FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES public.workflow_versions(tenant_id, id),
  FOREIGN KEY (tenant_id, from_status_id) REFERENCES public.statuses(tenant_id, id),
  FOREIGN KEY (tenant_id, to_status_id) REFERENCES public.statuses(tenant_id, id),
  UNIQUE (tenant_id, workflow_version_id, from_status_id, code),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.transitions', 'SELECT, INSERT');

CREATE TABLE public.schemes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  name text NOT NULL,
  management_mode text NOT NULL DEFAULT 'TEAM' CHECK (management_mode IN ('TEAM','COMPANY')),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.schemes', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.scheme_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  scheme_id uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  state text NOT NULL CHECK (state IN ('DRAFT','PUBLISHED','RETIRED')),
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES public.schemes(tenant_id, id),
  UNIQUE (tenant_id, scheme_id, revision),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX scheme_current ON public.scheme_versions(tenant_id, scheme_id) WHERE state = 'PUBLISHED';
SELECT public.secure_tenant_table('public.scheme_versions', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  key text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}$'),
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK (kind IN ('SOFTWARE','BUSINESS')),
  management_mode text NOT NULL DEFAULT 'TEAM' CHECK (management_mode IN ('TEAM','COMPANY')),
  template text NOT NULL DEFAULT 'STANDARD',
  template_revision integer NOT NULL DEFAULT 1 CHECK (template_revision > 0),
  next_number bigint NOT NULL DEFAULT 1 CHECK (next_number > 0),
  scheme_id uuid NOT NULL,
  settings jsonb NOT NULL DEFAULT '{"tabs":["board","issues"]}' CHECK (jsonb_typeof(settings) = 'object'),
  archived_at timestamptz,
  FOREIGN KEY (tenant_id, scheme_id) REFERENCES public.schemes(tenant_id, id),
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, id)
);
CREATE INDEX projects_active ON public.projects(tenant_id, name, id) WHERE archived_at IS NULL;
SELECT public.secure_tenant_table('public.projects', 'SELECT, INSERT, UPDATE');

ALTER TABLE public.invitations ADD CONSTRAINT invitations_project_fk
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id);

-- The issue counter is independent of the public project version.
CREATE FUNCTION public.protect_project_key() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.key <> OLD.key OR NEW.next_number < OLD.next_number THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PROJECT_KEY_RESERVED';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.protect_project_key() FROM PUBLIC;
CREATE TRIGGER protect_project_key BEFORE UPDATE OF key, next_number ON public.projects
FOR EACH ROW EXECUTE FUNCTION public.protect_project_key();

CREATE TABLE public.project_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('project_admin','member','viewer','guest','agent')),
  state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','DISABLED')),
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, project_id, user_id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX project_members_one_guest ON public.project_members(tenant_id, user_id)
  WHERE role = 'guest' AND state = 'ACTIVE';
CREATE INDEX project_members_active ON public.project_members(tenant_id, project_id, role, user_id)
  WHERE state = 'ACTIVE';
CREATE INDEX project_members_by_user ON public.project_members(tenant_id, user_id, project_id)
  WHERE state = 'ACTIVE';
SELECT public.secure_tenant_table('public.project_members', 'SELECT, INSERT, UPDATE');

CREATE FUNCTION public.project_member_access_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id, NEW.project_id, NEW.user_id) <> (OLD.tenant_id, OLD.project_id, OLD.user_id) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'PROJECT_MEMBERSHIP_IDENTITY_FIXED';
    END IF;
    IF NEW.state = OLD.state AND NEW.role = OLD.role THEN RETURN NULL; END IF;
  END IF;
  UPDATE public.tenants SET access_revision = access_revision + 1
  WHERE id = coalesce(NEW.tenant_id, OLD.tenant_id);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.project_member_access_changed() FROM PUBLIC;
CREATE TRIGGER project_member_access_changed AFTER INSERT OR UPDATE OR DELETE ON public.project_members
FOR EACH ROW EXECUTE FUNCTION public.project_member_access_changed();

CREATE TABLE public.scheme_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  type_id uuid NOT NULL,
  scheme_version_id uuid NOT NULL,
  workflow_version_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, type_id) REFERENCES public.issue_types(tenant_id, id),
  FOREIGN KEY (tenant_id, scheme_version_id) REFERENCES public.scheme_versions(tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES public.workflow_versions(tenant_id, id),
  UNIQUE (tenant_id, project_id, scheme_version_id, type_id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX scheme_bindings_current ON public.scheme_bindings(tenant_id, project_id, type_id) WHERE active;
CREATE INDEX scheme_bindings_active ON public.scheme_bindings(tenant_id, project_id, active, type_id);
SELECT public.secure_tenant_table('public.scheme_bindings', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.favorites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid NOT NULL,
  project_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id),
  UNIQUE (tenant_id, user_id, project_id),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.favorites', 'SELECT, INSERT, UPDATE, DELETE');

CREATE TABLE public.recent_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  viewed_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid NOT NULL,
  project_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id),
  UNIQUE (tenant_id, user_id, project_id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX recent_by_user ON public.recent_items(tenant_id, user_id, viewed_at DESC, id);
SELECT public.secure_tenant_table('public.recent_items', 'SELECT, INSERT, UPDATE, DELETE');

CREATE TABLE public.boards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  name text NOT NULL,
  kind text NOT NULL DEFAULT 'BASIC' CHECK (kind = 'BASIC'),
  layout jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(layout) = 'object'),
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id),
  UNIQUE (tenant_id, project_id),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.boards', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.board_columns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  board_id uuid NOT NULL,
  name text NOT NULL,
  name_en text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  FOREIGN KEY (tenant_id, board_id) REFERENCES public.boards(tenant_id, id),
  UNIQUE (tenant_id, board_id, position),
  UNIQUE (tenant_id, board_id, id),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.board_columns', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.board_column_statuses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  board_id uuid NOT NULL,
  column_id uuid NOT NULL,
  status_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, board_id, column_id) REFERENCES public.board_columns(tenant_id, board_id, id),
  FOREIGN KEY (tenant_id, status_id) REFERENCES public.statuses(tenant_id, id),
  UNIQUE (tenant_id, board_id, status_id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX board_columns_members ON public.board_column_statuses(tenant_id, board_id, column_id);
SELECT public.secure_tenant_table('public.board_column_statuses', 'SELECT, INSERT, UPDATE, DELETE');
