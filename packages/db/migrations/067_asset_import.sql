-- A source has a permanent identity. Rotating a token or changing its label
-- cannot change the matching key. Sources are private to the importing actor.
CREATE TABLE public.asset_import_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  schema_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  name text COLLATE pg_catalog."pg_c_utf8" NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,schema_id,id),
  UNIQUE (tenant_id,owner_id,id),
  FOREIGN KEY(tenant_id,schema_id) REFERENCES public.asset_schemas(tenant_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE UNIQUE INDEX asset_source_names ON public.asset_import_sources(tenant_id,schema_id,owner_id,lower(name));
SELECT public.secure_tenant_table('public.asset_import_sources','SELECT, INSERT, UPDATE');

-- One identifier per asset within each source. A device can be known to
-- another source, but can never belong to a different inventory namespace.
ALTER TABLE public.assets ADD CONSTRAINT asset_schema_identity UNIQUE(tenant_id,schema_id,id);
CREATE TABLE public.asset_source_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  schema_id uuid NOT NULL,
  source_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  external_id text NOT NULL CHECK(char_length(btrim(external_id)) BETWEEN 1 AND 256),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,source_id,external_id),
  UNIQUE (tenant_id,source_id,asset_id),
  FOREIGN KEY (tenant_id,schema_id,source_id) REFERENCES public.asset_import_sources(tenant_id,schema_id,id),
  FOREIGN KEY (tenant_id,schema_id,asset_id) REFERENCES public.assets(tenant_id,schema_id,id)
);
CREATE INDEX asset_keys_by_object ON public.asset_source_keys(tenant_id,asset_id);
SELECT public.secure_tenant_table('public.asset_source_keys','SELECT, INSERT');

-- A provider credential has no other scopes, cannot invoke an extension and
-- cannot identify a source owned by another user, even in the same tenant.
ALTER TABLE public.personal_tokens DROP CONSTRAINT personal_tokens_scopes_check,
  ADD COLUMN asset_source_id uuid,
  ADD CONSTRAINT personal_token_asset_source FOREIGN KEY(tenant_id,user_id,asset_source_id)
    REFERENCES public.asset_import_sources(tenant_id,owner_id,id),
  ADD CONSTRAINT personal_tokens_scopes_check CHECK(
    (asset_source_id IS NULL AND cardinality(scopes) BETWEEN 1 AND 3
      AND scopes <@ ARRAY['read','write','deploy'] AND array_position(scopes,NULL) IS NULL)
    OR (asset_source_id IS NOT NULL AND scopes=ARRAY['assets']::text[] AND extension_id IS NULL)
  );
CREATE INDEX token_source_active ON public.personal_tokens(tenant_id,asset_source_id)
  WHERE asset_source_id IS NOT NULL AND revoked_at IS NULL;
CREATE INDEX asset_plans_by_schema ON public.batch_plans(tenant_id,actor_id,(parameters->>'schema_id'),created_at DESC,id DESC)
  WHERE parameters->>'entity'='ASSET';
