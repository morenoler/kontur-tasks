CREATE TABLE public.groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX groups_by_name ON public.groups (tenant_id, lower(name COLLATE pg_catalog."pg_c_utf8"));
SELECT public.secure_tenant_table('public.groups', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.group_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  group_id uuid NOT NULL,
  user_id uuid NOT NULL,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, group_id, user_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.groups(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id, user_id)
);
CREATE INDEX groups_for_user ON public.group_members (tenant_id, user_id, group_id);
SELECT public.secure_tenant_table('public.group_members', 'SELECT, INSERT, DELETE');

CREATE TABLE public.security_levels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id),
  UNIQUE (tenant_id, project_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX levels_by_name ON public.security_levels (tenant_id, project_id, lower(name COLLATE pg_catalog."pg_c_utf8"));
SELECT public.secure_tenant_table('public.security_levels', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.security_level_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  level_id uuid NOT NULL,
  user_id uuid,
  group_id uuid,
  role text CHECK (role IN ('project_admin','member','viewer','guest','agent')),
  CHECK (num_nonnulls(user_id, group_id, role) = 1),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, level_id) REFERENCES public.security_levels(tenant_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.groups(tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE NULLS NOT DISTINCT (tenant_id, level_id, user_id, group_id, role)
);
SELECT public.secure_tenant_table('public.security_level_members', 'SELECT, INSERT, DELETE');

ALTER TABLE public.issues
  DROP CONSTRAINT issues_security_future,
  ADD CONSTRAINT issue_security_scope FOREIGN KEY (tenant_id, project_id, security_level_id)
    REFERENCES public.security_levels(tenant_id, project_id, id);
CREATE INDEX issues_by_level ON public.issues (tenant_id, project_id, security_level_id)
  WHERE security_level_id IS NOT NULL;

-- Subtasks derive visibility from their current parent, never from a copied value.
CREATE FUNCTION public.protect_subtask_security() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.security_level_id IS NOT NULL AND EXISTS (
    SELECT FROM public.issue_types t WHERE t.tenant_id = NEW.tenant_id AND t.id = NEW.type_id AND t.level = -1
  ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'SUBTASK_SECURITY_INHERITED';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.protect_subtask_security() FROM PUBLIC;
CREATE TRIGGER protect_subtask_security BEFORE INSERT OR UPDATE OF type_id, security_level_id ON public.issues
FOR EACH ROW EXECUTE FUNCTION public.protect_subtask_security();
