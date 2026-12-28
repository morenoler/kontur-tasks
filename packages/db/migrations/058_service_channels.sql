-- Signed inbound channels have an independent, rotatable secret. Each channel
-- belongs to the exact portal and request type allowed by its brand.
CREATE TABLE public.service_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  portal_id uuid NOT NULL,
  project_id uuid NOT NULL,
  request_type_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  kind text NOT NULL CHECK(kind IN ('EMAIL','WIDGET','CHAT')),
  enabled boolean NOT NULL DEFAULT true,
  sealed_key text NOT NULL,
  UNIQUE(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,portal_id,project_id,request_type_id)
    REFERENCES public.request_types(tenant_id,brand_id,portal_id,project_id,id)
);
CREATE INDEX channels_by_project ON public.service_channels(tenant_id,project_id,id);
SELECT public.secure_tenant_table('public.service_channels','SELECT, INSERT, UPDATE');

-- A subject line and a request key are never routing authority. A thread
-- is issued by the server, scoped to one channel and checked against live ACL.
CREATE TABLE public.channel_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  channel_id uuid NOT NULL,
  request_id uuid NOT NULL,
  UNIQUE(tenant_id,channel_id,id,request_id),
  UNIQUE(tenant_id,channel_id,request_id),
  FOREIGN KEY(tenant_id,brand_id,channel_id) REFERENCES public.service_channels(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,request_id) REFERENCES public.service_requests(tenant_id,brand_id,id)
);
SELECT public.secure_tenant_table('public.channel_threads','SELECT, INSERT');

CREATE TABLE public.channel_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  channel_id uuid NOT NULL,
  external_event_id text NOT NULL CHECK(length(btrim(external_event_id)) BETWEEN 1 AND 200),
  fingerprint text NOT NULL CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
  sender_email text NOT NULL CHECK(length(sender_email) BETWEEN 1 AND 254),
  sender_id uuid,
  confirmed_at timestamptz,
  state text NOT NULL CHECK(state IN ('QUARANTINED','FAILED','PROCESSED')),
  reason text CHECK(reason IN ('UNVERIFIED_SENDER','UNKNOWN_SENDER','CHANNEL_DISABLED','THREAD_REQUIRED',
    'THREAD_NOT_FOUND','FORM_CHANGED','INVALID_FORM','ROUTING_FAILED')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
  payload jsonb CHECK(jsonb_typeof(payload)='object'),
  request_id uuid,
  conversation_id uuid,
  CHECK((state='PROCESSED')=(payload IS NULL)),
  CHECK((state='PROCESSED')=(reason IS NULL)),
  CHECK((state='PROCESSED')=(request_id IS NOT NULL)),
  CHECK((request_id IS NULL)=(conversation_id IS NULL)),
  CHECK(confirmed_at IS NULL OR sender_id IS NOT NULL),
  UNIQUE(tenant_id,channel_id,external_event_id),
  FOREIGN KEY(tenant_id,brand_id,channel_id) REFERENCES public.service_channels(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,sender_id) REFERENCES public.customer_profiles(tenant_id,brand_id,user_id),
  FOREIGN KEY(tenant_id,channel_id,conversation_id,request_id) REFERENCES public.channel_threads(tenant_id,channel_id,id,request_id)
);
CREATE INDEX message_inbox ON public.channel_messages(tenant_id,channel_id,state,id);
CREATE INDEX pending_confirmation ON public.channel_messages(tenant_id,brand_id,sender_email,id)
  WHERE state='QUARANTINED';
SELECT public.secure_tenant_table('public.channel_messages','SELECT, INSERT, UPDATE');
