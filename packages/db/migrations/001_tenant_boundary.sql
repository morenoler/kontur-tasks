-- PostgreSQL 17+. Only the migration owner may grant access to new tables.
-- The migrator sets kontur.migration_role locally for each transaction.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
DO $grant$
DECLARE
  app_role name := current_setting('kontur.migration_role');
BEGIN
  EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', app_role);
  EXECUTE format('GRANT SELECT ON TABLE public.schema_migrations TO %I', app_role);
END $grant$;

CREATE FUNCTION public.current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

-- Invoker rights deliberately kept. Never elevate DDL from application sessions.
CREATE FUNCTION public.secure_tenant_table(
  target regclass,
  privileges text DEFAULT 'SELECT, INSERT, UPDATE, DELETE'
) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
DECLARE
  app_role name := current_setting('kontur.migration_role');
BEGIN
  IF privileges !~ '^(SELECT|INSERT|UPDATE|DELETE)(, *(SELECT|INSERT|UPDATE|DELETE))*$' THEN
    RAISE EXCEPTION 'Unsupported table privileges';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.oid = target AND n.nspname = 'public'
      AND c.relkind IN ('r','p') AND c.relowner = current_user::regrole
  ) THEN
    RAISE EXCEPTION 'Expected an application table owned by the migration role';
  END IF;
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', target);
  EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', target);
  EXECUTE format(
    'CREATE POLICY tenant_scope ON %s FOR ALL TO %I USING (tenant_id = public.current_tenant_id()) WITH CHECK (tenant_id = public.current_tenant_id())',
    target, app_role
  );
  -- Migration and narrowly scoped definer functions work with a non-superuser owner too.
  EXECUTE format(
    'CREATE POLICY migration_owner ON %s FOR ALL TO %I USING (true) WITH CHECK (true)',
    target, current_user
  );
  EXECUTE format('GRANT %s ON TABLE %s TO %I', privileges, target, app_role);
END $function$;
REVOKE ALL ON FUNCTION public.secure_tenant_table(regclass, text) FROM PUBLIC;

CREATE TABLE public.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  timezone text NOT NULL DEFAULT 'UTC',
  state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','DISABLED')),
  access_revision bigint NOT NULL DEFAULT 1 CHECK (access_revision > 0),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 320),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 160),
  locale text NOT NULL DEFAULT 'ru',
  timezone text NOT NULL DEFAULT 'UTC',
  preferences jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(preferences) = 'object'),
  state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','DISABLED')),
  password_hash text NOT NULL CHECK (length(password_hash) > 0),
  email_verified_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  user_id uuid NOT NULL REFERENCES public.users(id),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner','admin','member','guest','customer')),
  state text NOT NULL DEFAULT 'ACTIVE' CHECK (state IN ('ACTIVE','DISABLED')),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, user_id)
);
CREATE INDEX memberships_user_active ON public.memberships (user_id, tenant_id) WHERE state = 'ACTIVE';
CREATE INDEX memberships_owner_active ON public.memberships (tenant_id) WHERE state = 'ACTIVE' AND role = 'owner';
SELECT public.secure_tenant_table('public.memberships', 'SELECT, INSERT, UPDATE');

-- Organisation access revision serializes competing owner changes.
CREATE FUNCTION public.membership_access_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  target uuid := coalesce(NEW.tenant_id, OLD.tenant_id);
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.id <> OLD.id OR NEW.tenant_id <> OLD.tenant_id OR NEW.user_id <> OLD.user_id THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'MEMBERSHIP_IDENTITY_FIXED';
    END IF;
    IF NEW.role = OLD.role AND NEW.state = OLD.state THEN RETURN NULL; END IF;
  END IF;
  UPDATE public.tenants SET access_revision = access_revision + 1 WHERE id = target;
  IF TG_OP <> 'INSERT' AND OLD.role = 'owner' AND OLD.state = 'ACTIVE'
     AND NOT EXISTS (
       SELECT FROM public.memberships m
       JOIN public.users u ON u.id = m.user_id
       WHERE m.tenant_id = target AND m.role = 'owner' AND m.state = 'ACTIVE' AND u.state = 'ACTIVE'
     ) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'LAST_OWNER', CONSTRAINT = 'memberships_last_owner';
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.membership_access_changed() FROM PUBLIC;
CREATE TRIGGER membership_access_changed
AFTER INSERT OR UPDATE OR DELETE ON public.memberships
FOR EACH ROW EXECUTE FUNCTION public.membership_access_changed();

CREATE TABLE public.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id),
  digest text NOT NULL UNIQUE,
  csrf_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX sessions_active_user ON public.sessions(user_id, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX sessions_expiry ON public.sessions(expires_at);

CREATE TABLE public.auth_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id),
  digest text NOT NULL UNIQUE,
  purpose text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX auth_tokens_active_user ON public.auth_tokens(user_id, purpose, expires_at) WHERE revoked_at IS NULL;
CREATE INDEX auth_tokens_expiry ON public.auth_tokens(expires_at);

CREATE TABLE public.login_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject_digest text NOT NULL,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_subject ON public.login_attempts(subject_digest, attempted_at DESC);
CREATE INDEX login_attempts_expiry ON public.login_attempts(attempted_at);

CREATE TABLE public.invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  email text NOT NULL CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 320),
  roles text[] NOT NULL CHECK (cardinality(roles) > 0),
  project_id uuid,
  digest text NOT NULL,
  invited_by uuid NOT NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (digest),
  FOREIGN KEY (tenant_id, invited_by) REFERENCES public.memberships(tenant_id, user_id),
  CHECK (accepted_at IS NULL OR revoked_at IS NULL)
);
CREATE UNIQUE INDEX invitations_one_pending ON public.invitations(tenant_id, email)
  WHERE accepted_at IS NULL AND revoked_at IS NULL;
CREATE INDEX invitations_expiry ON public.invitations (tenant_id, expires_at) WHERE accepted_at IS NULL;
SELECT public.secure_tenant_table('public.invitations', 'SELECT, INSERT, UPDATE');

-- Bootstrap reads before app.tenant_id is bound. Expose identifiers and active roles only.
CREATE FUNCTION public.active_memberships(subject uuid)
RETURNS TABLE (id uuid, tenant_id uuid, user_id uuid, role text, state text, version bigint, access_revision bigint)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT m.id, m.tenant_id, m.user_id, m.role, m.state, m.version, t.access_revision
  FROM public.memberships m
  JOIN public.tenants t ON t.id = m.tenant_id
  JOIN public.users u ON u.id = m.user_id
  WHERE m.user_id = subject AND m.state = 'ACTIVE' AND t.state = 'ACTIVE' AND u.state = 'ACTIVE'
$$;
REVOKE ALL ON FUNCTION public.active_memberships(uuid) FROM PUBLIC;

CREATE FUNCTION public.invitation_tenant(token_digest text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT i.tenant_id FROM public.invitations i JOIN public.tenants t ON t.id = i.tenant_id
  WHERE i.digest = token_digest AND i.expires_at > now() AND i.accepted_at IS NULL
    AND i.revoked_at IS NULL AND t.state = 'ACTIVE'
$$;
REVOKE ALL ON FUNCTION public.invitation_tenant(text) FROM PUBLIC;

DO $grant$
DECLARE
  app_role name := current_setting('kontur.migration_role');
BEGIN
  EXECUTE format('GRANT SELECT, INSERT, UPDATE ON public.tenants, public.users TO %I', app_role);
  EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.sessions, public.auth_tokens, public.login_attempts TO %I', app_role);
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.active_memberships(uuid), public.invitation_tenant(text) TO %I', app_role);
END $grant$;
