-- Public-facing streams are rebuilt from this projection under current object permissions.
-- Raw event payloads, actor identifiers and credentials must never be copied here.
CREATE TABLE public.event_journal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  event_id uuid NOT NULL,
  position bigint NOT NULL CHECK (position > 0),
  aggregate_type text NOT NULL,
  aggregate_id uuid NOT NULL,
  aggregate_version bigint NOT NULL CHECK (aggregate_version > 0),
  event_seq integer NOT NULL CHECK (event_seq > 0),
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL,
  projected_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, position),
  UNIQUE (tenant_id, event_id),
  FOREIGN KEY (tenant_id, event_id) REFERENCES public.outbox_events(tenant_id, id)
);
CREATE INDEX event_journal_time ON public.event_journal(tenant_id, projected_at, position);
SELECT public.secure_tenant_table('public.event_journal', 'SELECT, INSERT');

ALTER TABLE public.deliveries ADD CONSTRAINT deliveries_lease_consistency CHECK (
  (state = 'PROCESSING' AND lease_until IS NOT NULL AND lease_token IS NOT NULL)
  OR (state <> 'PROCESSING' AND lease_until IS NULL AND lease_token IS NULL)
);

CREATE INDEX deliveries_incomplete ON public.deliveries(tenant_id, consumer, event_id)
  WHERE state <> 'SUCCEEDED';
