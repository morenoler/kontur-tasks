-- The scope of a local field is immutable in the API. Shared definitions can
-- narrow their applicability by project and/or type in their contexts.
CREATE TABLE public.custom_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  project_id uuid,
  kind text NOT NULL CHECK (kind IN ('TEXT','LONG_TEXT','NUMBER','DATE','DATETIME','CHECKBOX','SINGLE_SELECT','MULTI_SELECT','USER','URL')),
  active boolean NOT NULL DEFAULT true,
  read_roles text[] NOT NULL,
  write_roles text[] NOT NULL,
  CHECK (read_roles <@ ARRAY['project_admin','member','viewer','guest','agent'] AND cardinality(read_roles)>0),
  CHECK (write_roles <@ read_roles),
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  UNIQUE (tenant_id,id,kind)
);
CREATE INDEX custom_fields_by_project ON public.custom_fields(tenant_id,project_id,name,id);
SELECT public.secure_tenant_table('public.custom_fields', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.field_contexts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  field_id uuid NOT NULL,
  project_id uuid,
  type_id uuid,
  default_value jsonb,
  FOREIGN KEY (tenant_id,field_id) REFERENCES public.custom_fields(tenant_id,id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY (tenant_id,type_id) REFERENCES public.issue_types(tenant_id,id),
  UNIQUE NULLS NOT DISTINCT (tenant_id,field_id,project_id,type_id)
);
SELECT public.secure_tenant_table('public.field_contexts', 'SELECT, INSERT, DELETE');

CREATE TABLE public.screen_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  context_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('CREATE','VIEW','EDIT','TRANSITION')),
  position integer NOT NULL CHECK (position >= 0),
  required boolean NOT NULL,
  FOREIGN KEY (tenant_id,context_id) REFERENCES public.field_contexts(tenant_id,id) ON DELETE CASCADE,
  UNIQUE (tenant_id,context_id,operation)
);
SELECT public.secure_tenant_table('public.screen_fields', 'SELECT, INSERT');

CREATE TABLE public.field_options (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  field_id uuid NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  position integer NOT NULL CHECK (position >= 0),
  active boolean NOT NULL,
  FOREIGN KEY (tenant_id,field_id) REFERENCES public.custom_fields(tenant_id,id)
);
CREATE INDEX field_options_in_order ON public.field_options(tenant_id,field_id,position,id);
SELECT public.secure_tenant_table('public.field_options', 'SELECT, INSERT, UPDATE');

-- Each value has exactly one native representation. An absent value has no row.
-- Keep the wire representation for immutable history and structure-independent reads.
CREATE TABLE public.issue_field_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id,id),
  issue_id uuid NOT NULL,
  field_id uuid NOT NULL,
  kind text NOT NULL,
  value jsonb NOT NULL,
  text_value text,
  number_value numeric,
  date_value date,
  instant_value timestamptz,
  bool_value boolean,
  user_id uuid,
  option_ids uuid[],
  CHECK (num_nonnulls(text_value,number_value,date_value,instant_value,bool_value,user_id,option_ids)=1),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,field_id,kind) REFERENCES public.custom_fields(tenant_id,id,kind) DEFERRABLE INITIALLY DEFERRED,
  FOREIGN KEY (tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE (tenant_id,issue_id,field_id)
);
CREATE INDEX field_values_by_field ON public.issue_field_values(tenant_id,field_id,issue_id);
CREATE INDEX field_values_by_number ON public.issue_field_values(tenant_id,field_id,number_value,issue_id) WHERE number_value IS NOT NULL;
CREATE INDEX field_values_by_date ON public.issue_field_values(tenant_id,field_id,date_value,issue_id) WHERE date_value IS NOT NULL;
CREATE INDEX field_values_by_instant ON public.issue_field_values(tenant_id,field_id,instant_value,issue_id) WHERE instant_value IS NOT NULL;
CREATE INDEX field_values_by_bool ON public.issue_field_values(tenant_id,field_id,bool_value,issue_id) WHERE bool_value IS NOT NULL;
CREATE INDEX field_values_by_user ON public.issue_field_values(tenant_id,field_id,user_id,issue_id) WHERE user_id IS NOT NULL;
CREATE INDEX field_values_by_text ON public.issue_field_values(tenant_id,field_id,left(text_value,255),issue_id) WHERE text_value IS NOT NULL;
CREATE INDEX field_values_by_option ON public.issue_field_values USING gin (option_ids) WHERE option_ids IS NOT NULL;
SELECT public.secure_tenant_table('public.issue_field_values', 'SELECT, INSERT, UPDATE, DELETE');

CREATE FUNCTION public.type_issue_field() RETURNS trigger
  LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  val text := NEW.value #>> '{}';
  shape text := jsonb_typeof(NEW.value);
  known integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.issues i
    JOIN public.custom_fields f ON f.tenant_id=i.tenant_id AND f.id=NEW.field_id
      AND (f.project_id IS NULL OR f.project_id=i.project_id)
    JOIN public.field_contexts c ON c.tenant_id=f.tenant_id AND c.field_id=f.id
      AND (c.project_id IS NULL OR c.project_id=i.project_id)
      AND (c.type_id IS NULL OR c.type_id=i.type_id)
    WHERE i.tenant_id=NEW.tenant_id AND i.id=NEW.issue_id AND f.kind=NEW.kind
  ) THEN RAISE EXCEPTION 'INVALID_FIELD_CONTEXT' USING ERRCODE='23514'; END IF;
  NEW.text_value := NULL; NEW.number_value := NULL; NEW.date_value := NULL;
  NEW.instant_value := NULL; NEW.bool_value := NULL; NEW.user_id := NULL; NEW.option_ids := NULL;
  CASE
    WHEN NEW.kind IN ('TEXT','LONG_TEXT','URL') AND shape='string' AND btrim(val) <> '' THEN NEW.text_value := val;
    WHEN NEW.kind='NUMBER' AND shape='number' THEN NEW.number_value := val::numeric;
    WHEN NEW.kind='DATE' AND shape='string' AND val ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN NEW.date_value := val::date;
    WHEN NEW.kind='DATETIME' AND shape='string' AND val ~ 'T.*Z$' THEN NEW.instant_value := val::timestamptz;
    WHEN NEW.kind='CHECKBOX' AND shape='boolean' THEN NEW.bool_value := val::boolean;
    WHEN NEW.kind='USER' AND shape='string' THEN NEW.user_id := val::uuid;
    WHEN NEW.kind='SINGLE_SELECT' AND shape='string' THEN NEW.option_ids := ARRAY[val::uuid];
    WHEN NEW.kind='MULTI_SELECT' AND shape='array' THEN
      NEW.option_ids := ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(NEW.value) x);
    ELSE RAISE EXCEPTION 'INVALID_FIELD_TYPE' USING ERRCODE='23514';
  END CASE;
  IF NEW.option_ids IS NOT NULL THEN
    SELECT count(*) INTO known FROM public.field_options o
      WHERE o.tenant_id=NEW.tenant_id AND o.field_id=NEW.field_id AND o.id=ANY(NEW.option_ids);
    IF known=0 OR known<>cardinality(NEW.option_ids) THEN
      RAISE EXCEPTION 'INVALID_FIELD_OPTIONS' USING ERRCODE='23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER issue_field_type BEFORE INSERT OR UPDATE ON public.issue_field_values
  FOR EACH ROW EXECUTE FUNCTION public.type_issue_field();
