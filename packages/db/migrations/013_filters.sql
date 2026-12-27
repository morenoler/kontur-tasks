CREATE TABLE public.filters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  owner_id uuid NOT NULL,
  name text COLLATE pg_catalog."pg_c_utf8" NOT NULL CHECK (name = btrim(name) AND length(name) BETWEEN 1 AND 160),
  jql text NOT NULL CHECK (length(jql) BETWEEN 1 AND 8192 AND length(btrim(jql)) > 0),
  columns text[] NOT NULL CHECK (array_ndims(columns) = 1 AND cardinality(columns) > 0 AND array_position(columns,NULL) IS NULL),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, owner_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX filters_owner_page ON public.filters(tenant_id, owner_id, name, id);
SELECT public.secure_tenant_table('public.filters');

-- Existing basic boards remain unfiltered. A board must release its filter before deletion.
ALTER TABLE public.boards ADD COLUMN filter_id uuid;
ALTER TABLE public.boards ADD CONSTRAINT boards_filter_fk
  FOREIGN KEY (tenant_id, filter_id) REFERENCES public.filters(tenant_id, id) ON DELETE RESTRICT;
CREATE INDEX boards_filter ON public.boards(tenant_id, filter_id) WHERE filter_id IS NOT NULL;
