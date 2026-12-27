-- Recovery mail is associated with a global user identity. Invitation delivery
-- uses the same organization policy as the invitation. Neither queue stores a token.
ALTER TABLE public.auth_tokens
  ADD COLUMN mail_attempt integer NOT NULL DEFAULT 0,
  ADD COLUMN mail_after timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN mail_sent_at timestamptz;
ALTER TABLE public.invitations
  ADD COLUMN mail_attempt integer NOT NULL DEFAULT 0,
  ADD COLUMN mail_after timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN mail_sent_at timestamptz;
CREATE INDEX reset_delivery_ready ON public.auth_tokens(mail_after, id)
  WHERE mail_sent_at IS NULL AND revoked_at IS NULL AND purpose='reset';
CREATE INDEX invitation_delivery_ready ON public.invitations(tenant_id, mail_after, id)
  WHERE mail_sent_at IS NULL AND revoked_at IS NULL AND accepted_at IS NULL;

CREATE TABLE public.profile_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id),
  key text NOT NULL CHECK (length(key) BETWEEN 1 AND 255),
  fingerprint text NOT NULL,
  profile jsonb NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '24 hours'),
  UNIQUE(user_id,key)
);
CREATE INDEX profile_commands_expiry ON public.profile_commands(expires_at);
DO $grant$
DECLARE app_role name := current_setting('kontur.migration_role');
BEGIN
  EXECUTE format('GRANT SELECT, INSERT, DELETE ON public.profile_commands TO %I', app_role);
END $grant$;
