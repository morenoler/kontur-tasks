CREATE TABLE public.filter_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  filter_id uuid NOT NULL,
  subject_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('VIEW','EDIT')),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,filter_id,subject_id),
  FOREIGN KEY (tenant_id,filter_id) REFERENCES public.filters(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,subject_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX granted_filters ON public.filter_grants(tenant_id,subject_id,filter_id);
SELECT public.secure_tenant_table('public.filter_grants','SELECT, INSERT, DELETE');

CREATE TABLE public.filter_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  filter_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  schedule jsonb NOT NULL CHECK (
    jsonb_typeof(schedule)='object' AND schedule ?& ARRAY['time','weekdays']
    AND schedule->>'time' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND jsonb_array_length(schedule->'weekdays') BETWEEN 1 AND 7
    AND schedule->'weekdays' <@ '[1,2,3,4,5,6,7]'::jsonb
  ),
  timezone text NOT NULL CHECK (length(timezone) BETWEEN 1 AND 100),
  send_empty boolean NOT NULL,
  next_at timestamptz NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,id,recipient_id),
  UNIQUE (tenant_id,filter_id,recipient_id,timezone,schedule),
  FOREIGN KEY (tenant_id,filter_id) REFERENCES public.filters(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,recipient_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX subscriptions_due ON public.filter_subscriptions(tenant_id,next_at,id);
SELECT public.secure_tenant_table('public.filter_subscriptions');

-- Never persist names, raw query results or counts. Every read intersects
-- this bounded, ordered list with the recipient's current permissions.
CREATE TABLE public.filter_digests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  subscription_id uuid NOT NULL,
  recipient_id uuid NOT NULL,
  scheduled_at timestamptz NOT NULL,
  issue_ids uuid[] NOT NULL CHECK (cardinality(issue_ids)<=200 AND array_position(issue_ids,NULL) IS NULL),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,subscription_id,scheduled_at),
  FOREIGN KEY (tenant_id,subscription_id,recipient_id)
    REFERENCES public.filter_subscriptions(tenant_id,id,recipient_id) ON DELETE CASCADE
);
CREATE INDEX digest_inbox ON public.filter_digests(tenant_id,recipient_id,scheduled_at DESC,id DESC);
SELECT public.secure_tenant_table('public.filter_digests','SELECT, INSERT');
