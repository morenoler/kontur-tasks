-- One currently authorized browser per organization and account. A fresh
-- UUID prevents any pending deliveries from following a replacement device.
CREATE TABLE public.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  user_id uuid NOT NULL,
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  encrypted_subscription text NOT NULL CHECK (length(encrypted_subscription) BETWEEN 1 AND 8192),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,user_id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.push_subscriptions');
ALTER TABLE public.notifications DROP CONSTRAINT notifications_channel_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_channel_check CHECK (channel IN ('IN_APP','EMAIL','PUSH')),
  ADD COLUMN message text CHECK (length(message) BETWEEN 1 AND 2048),
  ADD COLUMN device_id uuid,
  ADD CONSTRAINT notifications_device_check CHECK ((channel='PUSH')=(device_id IS NOT NULL));
-- device_id deliberately survives revocation as a non-resolvable identifier.
-- Its value cannot be used to address a new subscription for the same user.
CREATE INDEX notifications_channel_user ON public.notifications(tenant_id,user_id,channel,created_at DESC,id DESC);
