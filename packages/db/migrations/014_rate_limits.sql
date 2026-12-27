-- Q1-02. Tenant administrators may configure 1..5x the standard quotas.
CREATE TABLE public.rate_limits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  read integer NOT NULL DEFAULT 300 CHECK (read BETWEEN 1 AND 1500),
  write integer NOT NULL DEFAULT 60 CHECK (write BETWEEN 1 AND 300),
  search integer NOT NULL DEFAULT 20 CHECK (search BETWEEN 1 AND 100),
  public_form integer NOT NULL DEFAULT 10 CHECK (public_form BETWEEN 1 AND 50),
  UNIQUE (tenant_id),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.rate_limits', 'SELECT, INSERT, UPDATE');

-- One bounded rolling window per member and operation. Reused after inactivity.
CREATE TABLE public.rate_windows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  user_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('read','write','search')),
  samples timestamptz[] NOT NULL DEFAULT '{}' CHECK (cardinality(samples) <= 1500),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, user_id, kind),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.rate_windows', 'SELECT, INSERT, UPDATE');

-- Keep the lock, clock, admission decision and update within one server call.
-- -1 = no active membership, 0 = admitted, positive = Retry-After seconds.
CREATE FUNCTION public.consume_request_limit(subject uuid, bucket text) RETURNS integer
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog
AS $function$
DECLARE
  scope_id uuid := public.current_tenant_id();
  window_id uuid;
  history timestamptz[];
  observed_at timestamptz;
  allowed integer;
  boundary integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.memberships m
      JOIN public.users u ON u.id = m.user_id
      JOIN public.tenants t ON t.id = m.tenant_id
    WHERE m.tenant_id = scope_id AND m.user_id = subject
      AND m.state = 'ACTIVE' AND u.state = 'ACTIVE' AND t.state = 'ACTIVE'
  ) THEN RETURN -1; END IF;

  INSERT INTO public.rate_windows(tenant_id, user_id, kind)
    VALUES (scope_id, subject, bucket)
    ON CONFLICT (tenant_id, user_id, kind) DO NOTHING;
  SELECT id, samples INTO STRICT window_id, history FROM public.rate_windows
    WHERE tenant_id = scope_id AND user_id = subject AND kind = bucket FOR UPDATE;
  SELECT CASE bucket WHEN 'read' THEN read WHEN 'write' THEN write ELSE search END
    INTO allowed FROM public.rate_limits WHERE tenant_id = scope_id;
  allowed := coalesce(allowed, CASE bucket WHEN 'read' THEN 300 WHEN 'write' THEN 60 ELSE 20 END);
  observed_at := clock_timestamp();
  SELECT coalesce(array_agg(sample ORDER BY sample), '{}'::timestamptz[]) INTO history
    FROM unnest(history) AS sample WHERE sample > observed_at - interval '60 seconds';

  -- A reduced quota can be exceeded by more than one previously admitted call.
  boundary := cardinality(history) - allowed + 1;
  IF boundary > 0 THEN
    RETURN greatest(1, ceil(extract(epoch FROM
      (history[boundary] + interval '60 seconds' - observed_at)))::integer);
  END IF;
  UPDATE public.rate_windows SET samples = array_append(history, observed_at),
      updated_at = observed_at, version = version + 1
    WHERE tenant_id = scope_id AND id = window_id;
  RETURN 0;
END $function$;
REVOKE ALL ON FUNCTION public.consume_request_limit(uuid, text) FROM PUBLIC;
DO $grant$
BEGIN
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.consume_request_limit(uuid, text) TO %I',
    current_setting('kontur.migration_role'));
END $grant$;

-- A2-06. The unique constraint covers outgoing edges, the second index incoming ones.
CREATE TABLE public.issue_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  source_id uuid NOT NULL,
  target_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('BLOCKS','DUPLICATES','RELATES')),
  CHECK (source_id <> target_id),
  CHECK (kind <> 'RELATES' OR source_id < target_id),
  FOREIGN KEY (tenant_id, source_id) REFERENCES public.issues(tenant_id, id),
  FOREIGN KEY (tenant_id, target_id) REFERENCES public.issues(tenant_id, id),
  CONSTRAINT issue_links_forward UNIQUE (tenant_id, source_id, target_id, kind),
  UNIQUE (tenant_id, id)
);
CREATE INDEX issue_links_reverse ON public.issue_links(tenant_id, target_id, source_id, kind);
SELECT public.secure_tenant_table('public.issue_links', 'SELECT, INSERT, DELETE');

-- Internal notes never enter the issue search_document. Future service searches
-- must still check comment visibility and the current ACL of the parent issue.
CREATE INDEX comments_internal_document_gin ON public.comments USING gin(
  to_tsvector('simple'::regconfig, lower(body COLLATE pg_catalog."pg_c_utf8"))
) WHERE visibility = 'INTERNAL' AND deleted_at IS NULL;
