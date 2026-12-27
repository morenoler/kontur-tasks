-- Outbox events are append-only for the application role. Delivery state is independent.
CREATE TABLE public.outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version bigint NOT NULL CHECK (aggregate_version > 0),
  event_seq integer NOT NULL DEFAULT 1 CHECK (event_seq > 0),
  event_type text NOT NULL,
  schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version > 0),
  actor_id uuid,
  correlation_id uuid NOT NULL,
  causation_id uuid,
  payload jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, aggregate_type, aggregate_id, aggregate_version, event_seq),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES public.memberships(tenant_id, user_id)
);
CREATE INDEX outbox_stream ON public.outbox_events(tenant_id, occurred_at, id);
CREATE INDEX outbox_correlation ON public.outbox_events(tenant_id, correlation_id);
SELECT public.secure_tenant_table('public.outbox_events', 'SELECT, INSERT');

CREATE TABLE public.deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  event_id uuid NOT NULL,
  consumer text NOT NULL,
  state text NOT NULL DEFAULT 'PENDING'
    CHECK (state IN ('PENDING','PROCESSING','SUCCEEDED','FAILED','UNKNOWN')),
  attempt integer NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  next_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  lease_token uuid,
  error_code text,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, event_id, consumer),
  FOREIGN KEY (tenant_id, event_id) REFERENCES public.outbox_events(tenant_id, id)
);
CREATE INDEX deliveries_ready ON public.deliveries(tenant_id, next_at, id) WHERE state = 'PENDING';
CREATE INDEX deliveries_reclaim ON public.deliveries(tenant_id, lease_until, id) WHERE state = 'PROCESSING';
SELECT public.secure_tenant_table('public.deliveries', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.processed_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  event_id uuid NOT NULL,
  consumer text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, consumer, event_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES public.outbox_events(tenant_id, id)
);
SELECT public.secure_tenant_table('public.processed_events', 'SELECT, INSERT');

CREATE TABLE public.audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  actor_id uuid,
  subject_id uuid,
  action text NOT NULL,
  target_type text NOT NULL,
  target_id uuid,
  outcome text NOT NULL CHECK (outcome IN ('SUCCESS','DENIED','ERROR')),
  changes jsonb NOT NULL DEFAULT '{}',
  trace_id text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id)
);
CREATE INDEX audit_time ON public.audit_log (tenant_id, occurred_at DESC, id);
CREATE INDEX audit_actor ON public.audit_log (tenant_id, actor_id, occurred_at DESC);
CREATE INDEX audit_target ON public.audit_log (tenant_id, target_type, target_id, occurred_at DESC);
SELECT public.secure_tenant_table('public.audit_log', 'SELECT, INSERT');

CREATE TABLE public.idempotency_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  subject_id text NOT NULL,
  method text NOT NULL,
  path text NOT NULL,
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
  fingerprint text NOT NULL,
  response_status integer CHECK (response_status BETWEEN 100 AND 599),
  response_body jsonb,
  response_headers jsonb,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, subject_id, method, path, key)
);
CREATE INDEX idempotency_expiry ON public.idempotency_records(tenant_id, expires_at);
SELECT public.secure_tenant_table('public.idempotency_records');
