-- Only verified packages can assign delegated keys or subscribe a webhook.
-- An installation owns its subscription. Other subscriptions at the same
-- connection remain independent when the installation is removed.
ALTER TABLE public.extension_installs
 ADD COLUMN connection_id uuid,
 ADD CONSTRAINT extension_connection_fk FOREIGN KEY (tenant_id,connection_id)
   REFERENCES public.connections(tenant_id,id),
 ADD CONSTRAINT extension_connection_unique UNIQUE (tenant_id,id,connection_id);
CREATE INDEX extension_connections ON public.extension_installs(tenant_id,connection_id)
 WHERE connection_id IS NOT NULL AND state='ACTIVE';

ALTER TABLE public.webhook_subscriptions
 ADD COLUMN extension_id uuid,
 ADD CONSTRAINT subscribed_extension_fk FOREIGN KEY(tenant_id,extension_id,connection_id)
  REFERENCES public.extension_installs(tenant_id,id,connection_id);
CREATE UNIQUE INDEX one_extension_subscription ON public.webhook_subscriptions(tenant_id,extension_id)
 WHERE extension_id IS NOT NULL;

ALTER TABLE public.personal_tokens
 ADD COLUMN extension_id uuid,
 ADD CONSTRAINT token_extension_fk FOREIGN KEY (tenant_id,extension_id)
  REFERENCES public.extension_installs(tenant_id,id),
 ADD CONSTRAINT extension_keys_read_only CHECK (extension_id IS NULL OR scopes=ARRAY['read']::text[]);
CREATE INDEX extension_keys ON public.personal_tokens(tenant_id,extension_id)
 WHERE extension_id IS NOT NULL AND revoked_at IS NULL;
