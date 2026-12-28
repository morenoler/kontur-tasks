-- Существующие стандартные профили SCALE получают новый модуль.
-- Настроенные вручную списки модулей сохраняются.
UPDATE public.tenant_features
  SET modules=array_append(modules,'ASSETS'),version=version+1,updated_at=clock_timestamp()
  WHERE profile='SCALE' AND NOT ('ASSETS'=ANY(modules));

CREATE TABLE public.asset_schemas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  key text NOT NULL CHECK(key ~ '^[A-Za-z][A-Za-z0-9_]{0,62}$'),
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 160),
  link_kinds text[] NOT NULL CHECK(array_position(link_kinds,NULL) IS NULL),
  UNIQUE(tenant_id,project_id,key),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.asset_schemas','SELECT, INSERT, UPDATE');

CREATE TABLE public.asset_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  schema_id uuid NOT NULL,
  key text NOT NULL CHECK(key ~ '^[A-Za-z][A-Za-z0-9_]{0,62}$'),
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 160),
  statuses text[] NOT NULL CHECK(cardinality(statuses)>0 AND array_position(statuses,NULL) IS NULL),
  UNIQUE(tenant_id,schema_id,key),
  UNIQUE(tenant_id,schema_id,id),
  FOREIGN KEY(tenant_id,schema_id) REFERENCES public.asset_schemas(tenant_id,id)
);
SELECT public.secure_tenant_table('public.asset_types');

CREATE TABLE public.asset_attributes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  type_id uuid NOT NULL,
  key text NOT NULL CHECK(key ~ '^[A-Za-z][A-Za-z0-9_]{0,62}$'),
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 160),
  kind text NOT NULL CHECK(kind IN ('TEXT','NUMBER','DATE','BOOLEAN','ENUM','USER','OBJECT')),
  required boolean NOT NULL,
  is_unique boolean NOT NULL,
  restricted boolean NOT NULL,
  options text[] NOT NULL CHECK(array_position(options,NULL) IS NULL),
  CHECK((kind='ENUM')=(cardinality(options)>0)),
  CHECK(key<>'serial_number' OR (kind='TEXT' AND is_unique)),
  UNIQUE(tenant_id,type_id,key), UNIQUE(tenant_id,type_id,id),
  FOREIGN KEY(tenant_id,type_id) REFERENCES public.asset_types(tenant_id,id) ON DELETE CASCADE
);
SELECT public.secure_tenant_table('public.asset_attributes');

CREATE TABLE public.assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  schema_id uuid NOT NULL,
  type_id uuid NOT NULL,
  asset_key text COLLATE pg_catalog."pg_c_utf8" NOT NULL CHECK(char_length(btrim(asset_key)) BETWEEN 1 AND 128),
  status text NOT NULL CHECK(status ~ '^[A-Z][A-Z0-9_]{0,62}$'),
  owner_id uuid,
  attributes jsonb NOT NULL CHECK(jsonb_typeof(attributes)='object'),
  UNIQUE(tenant_id,type_id,id),
  FOREIGN KEY(tenant_id,schema_id,type_id) REFERENCES public.asset_types(tenant_id,schema_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE UNIQUE INDEX asset_keys_unique ON public.assets(tenant_id,schema_id,lower(asset_key));
CREATE INDEX assets_by_schema ON public.assets(tenant_id,schema_id,asset_key,id);
CREATE INDEX assets_by_type ON public.assets(tenant_id,type_id,status,id);
CREATE INDEX assets_by_owner ON public.assets(tenant_id,owner_id,id) WHERE owner_id IS NOT NULL;
CREATE INDEX asset_attribute_values ON public.assets USING gin(attributes jsonb_path_ops);
SELECT public.secure_tenant_table('public.assets','SELECT, INSERT, UPDATE');

-- Даже при конкурирующих записях нормализованный ключ указывает на один объект.
CREATE TABLE public.asset_unique_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  type_id uuid NOT NULL,
  attribute_id uuid NOT NULL,
  asset_id uuid NOT NULL,
  normalized text NOT NULL CHECK(octet_length(normalized) BETWEEN 1 AND 1024),
  UNIQUE(tenant_id,type_id,attribute_id,normalized),
  UNIQUE(tenant_id,asset_id,attribute_id),
  FOREIGN KEY(tenant_id,type_id,attribute_id) REFERENCES public.asset_attributes(tenant_id,type_id,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,type_id,asset_id) REFERENCES public.assets(tenant_id,type_id,id)
);
SELECT public.secure_tenant_table('public.asset_unique_values','SELECT, INSERT, DELETE');

CREATE TABLE public.asset_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  source_id uuid NOT NULL,
  target_id uuid NOT NULL CHECK(source_id<>target_id),
  kind text NOT NULL CHECK(char_length(kind) BETWEEN 1 AND 68),
  attribute_id uuid,
  CHECK((attribute_id IS NOT NULL)=(kind LIKE 'attr.%')),
  UNIQUE(tenant_id,source_id,target_id,kind),
  UNIQUE(tenant_id,source_id,attribute_id),
  FOREIGN KEY(tenant_id,source_id) REFERENCES public.assets(tenant_id,id),
  FOREIGN KEY(tenant_id,target_id) REFERENCES public.assets(tenant_id,id),
  FOREIGN KEY(tenant_id,attribute_id) REFERENCES public.asset_attributes(tenant_id,id)
);
CREATE INDEX asset_incoming ON public.asset_links(tenant_id,target_id,source_id);
SELECT public.secure_tenant_table('public.asset_links','SELECT, INSERT, DELETE');

CREATE TABLE public.issue_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  asset_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  UNIQUE(tenant_id,asset_id,issue_id),
  FOREIGN KEY(tenant_id,asset_id) REFERENCES public.assets(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id)
);
CREATE INDEX assets_for_issue ON public.issue_assets(tenant_id,issue_id,asset_id);
SELECT public.secure_tenant_table('public.issue_assets','SELECT, INSERT, DELETE');

CREATE TABLE public.asset_loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  asset_id uuid NOT NULL,
  request_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  asset_key text NOT NULL CHECK(char_length(btrim(asset_key)) BETWEEN 1 AND 128),
  type_name text NOT NULL CHECK(char_length(btrim(type_name)) BETWEEN 1 AND 160),
  issued_by uuid NOT NULL,
  returned_by uuid,
  returned_at timestamptz,
  disposition text CHECK(disposition IN ('AVAILABLE','REPAIR')),
  CHECK((returned_at IS NULL)=(disposition IS NULL) AND (returned_at IS NULL)=(returned_by IS NULL)),
  FOREIGN KEY(tenant_id,asset_id) REFERENCES public.assets(tenant_id,id),
  FOREIGN KEY(tenant_id,request_id) REFERENCES public.service_requests(tenant_id,id),
  FOREIGN KEY(tenant_id,recipient_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,issued_by) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,returned_by) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE UNIQUE INDEX one_active_loan ON public.asset_loans(tenant_id,asset_id) WHERE returned_at IS NULL;
CREATE INDEX issued_by_request ON public.asset_loans(tenant_id,request_id,asset_id);
SELECT public.secure_tenant_table('public.asset_loans','SELECT, INSERT, UPDATE');

CREATE TABLE public.asset_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  asset_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  action text NOT NULL,
  changes jsonb NOT NULL CHECK(jsonb_typeof(changes)='object'),
  UNIQUE(tenant_id,asset_id,version),
  FOREIGN KEY(tenant_id,asset_id) REFERENCES public.assets(tenant_id,id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.asset_history','SELECT, INSERT');

CREATE FUNCTION public.guard_asset_loan() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE object_id uuid;
BEGIN
  IF TG_TABLE_NAME='assets' THEN object_id:=NEW.id;
  ELSIF TG_OP='DELETE' THEN object_id:=OLD.asset_id;
  ELSE object_id:=NEW.asset_id; END IF;
  IF EXISTS (
    SELECT FROM public.assets a
    LEFT JOIN public.asset_loans l ON l.tenant_id=a.tenant_id AND l.asset_id=a.id AND l.returned_at IS NULL
    LEFT JOIN public.service_requests r ON r.tenant_id=l.tenant_id AND r.id=l.request_id
    LEFT JOIN public.issue_assets field ON field.tenant_id=r.tenant_id AND field.issue_id=r.issue_id AND field.asset_id=a.id
    WHERE a.tenant_id=public.current_tenant_id() AND a.id=object_id AND
      ((a.status='ASSIGNED')<>(l.id IS NOT NULL)
        OR l.id IS NOT NULL AND (l.recipient_id IS DISTINCT FROM a.owner_id OR field.id IS NULL))
  ) THEN RAISE EXCEPTION 'inconsistent asset loan' USING ERRCODE='23514'; END IF;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_asset_loan() FROM PUBLIC;
CREATE CONSTRAINT TRIGGER asset_loan_state AFTER INSERT OR UPDATE ON public.assets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guard_asset_loan();
CREATE CONSTRAINT TRIGGER asset_loan_recipient AFTER INSERT OR UPDATE ON public.asset_loans
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guard_asset_loan();
CREATE CONSTRAINT TRIGGER asset_loan_issue AFTER DELETE ON public.issue_assets
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guard_asset_loan();
