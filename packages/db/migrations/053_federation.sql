-- Neither a matching e-mail address nor an organisation administrator may
-- attach an identity provider to another person's existing account.
ALTER TABLE public.users ADD COLUMN directory_owner uuid REFERENCES public.tenants(id);
ALTER TABLE public.sessions ADD COLUMN identity_org uuid REFERENCES public.tenants(id);
CREATE INDEX session_identity_org ON public.sessions(identity_org,user_id) WHERE identity_org IS NOT NULL AND revoked_at IS NULL;

CREATE FUNCTION public.check_directory_org() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 IF EXISTS(SELECT FROM public.users u WHERE u.id=NEW.user_id AND u.directory_owner IS NOT NULL AND u.directory_owner<>NEW.tenant_id) THEN
   RAISE EXCEPTION 'DIRECTORY_USER_OUT_OF_SCOPE' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.check_directory_org() FROM PUBLIC;
CREATE TRIGGER directory_member BEFORE INSERT OR UPDATE OF user_id,tenant_id ON public.memberships
FOR EACH ROW EXECUTE FUNCTION public.check_directory_org();

CREATE TABLE public.oidc_attempts(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  state_digest text NOT NULL UNIQUE CHECK(length(state_digest)=64),
  browser_digest text NOT NULL CHECK(length(browser_digest)=64),
  issuer text NOT NULL,
  client_id text NOT NULL,
  user_id uuid,
  session_id uuid REFERENCES public.sessions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '5 minutes',
  CHECK((session_id IS NULL)=(user_id IS NULL)),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX oidc_expiry ON public.oidc_attempts(tenant_id,expires_at);
SELECT public.secure_tenant_table('public.oidc_attempts','SELECT, INSERT, DELETE');

CREATE TABLE public.oidc_links(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  user_id uuid NOT NULL,
  issuer text NOT NULL,
  subject text NOT NULL CHECK(length(subject) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,issuer,subject), UNIQUE(tenant_id,user_id), UNIQUE(tenant_id,id)
);
SELECT public.secure_tenant_table('public.oidc_links','SELECT, INSERT, DELETE');

CREATE TABLE public.directory_tokens(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  owner_id uuid NOT NULL,
  name text NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
  digest text NOT NULL UNIQUE CHECK(length(digest)=64),
  scopes text[] NOT NULL CHECK (cardinality(scopes)>0 AND scopes <@ ARRAY['users.read','users.write','groups.read','groups.write'] AND array_position(scopes,NULL) IS NULL),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,id)
);
CREATE INDEX directory_owner ON public.directory_tokens(tenant_id,owner_id,id);
SELECT public.secure_tenant_table('public.directory_tokens','SELECT, INSERT, UPDATE');

CREATE TABLE public.scim_users(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  user_id uuid NOT NULL,
  external_id text CHECK(length(external_id) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz,
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,user_id), UNIQUE(tenant_id,id)
);
CREATE UNIQUE INDEX scim_user_external ON public.scim_users(tenant_id,external_id) WHERE deleted_at IS NULL;
SELECT public.secure_tenant_table('public.scim_users','SELECT, INSERT, UPDATE');

CREATE TABLE public.scim_groups(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  group_id uuid NOT NULL,
  external_id text CHECK(length(external_id) BETWEEN 1 AND 255),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz,
  FOREIGN KEY(tenant_id,group_id) REFERENCES public.groups(tenant_id,id),
  UNIQUE (tenant_id,group_id), UNIQUE (tenant_id,id)
);
CREATE UNIQUE INDEX scim_group_external ON public.scim_groups(tenant_id,external_id) WHERE deleted_at IS NULL;
SELECT public.secure_tenant_table('public.scim_groups','SELECT, INSERT, UPDATE');

-- Invalidate active streams as well as future browser requests. Turning
-- IDENTITY back on does not revive prior directory credentials or sessions.
CREATE FUNCTION public.close_identity_sessions() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
 IF TG_TABLE_NAME='tenant_features' THEN
   IF NOT ('IDENTITY'=ANY(NEW.modules)) THEN
     UPDATE public.sessions SET revoked_at=clock_timestamp()
      WHERE identity_org=NEW.tenant_id AND revoked_at IS NULL;
     UPDATE public.directory_tokens SET revoked_at=clock_timestamp(), version=version+1
      WHERE tenant_id=NEW.tenant_id AND revoked_at IS NULL;
     DELETE FROM public.oidc_attempts WHERE tenant_id=NEW.tenant_id;
   END IF;
 ELSE
   IF NEW.state<>'ACTIVE' THEN
     UPDATE public.sessions SET revoked_at=clock_timestamp()
      WHERE identity_org=NEW.tenant_id AND user_id=NEW.user_id AND revoked_at IS NULL;
   END IF;
   IF NEW.state<>'ACTIVE' OR NEW.role NOT IN ('owner','admin') THEN
     UPDATE public.directory_tokens SET revoked_at=clock_timestamp(), version=version+1
      WHERE tenant_id=NEW.tenant_id AND owner_id=NEW.user_id AND revoked_at IS NULL;
   END IF;
 END IF;
 RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.close_identity_sessions() FROM PUBLIC;
CREATE TRIGGER revoke_identity_settings AFTER INSERT OR UPDATE OF modules ON public.tenant_features
FOR EACH ROW EXECUTE FUNCTION public.close_identity_sessions();
CREATE TRIGGER revoke_identity_member AFTER UPDATE OF state,role ON public.memberships
FOR EACH ROW EXECUTE FUNCTION public.close_identity_sessions();
