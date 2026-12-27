-- A subscription and a vote have their own lifetimes. Re-subscribing gets
-- a fresh identity so pending notifications cannot cross an opt-out.
CREATE TABLE public.issue_watchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  issue_id uuid NOT NULL,
  user_id uuid NOT NULL,
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,issue_id,user_id)
);
CREATE INDEX issue_watchers_by_user ON public.issue_watchers(tenant_id,user_id,issue_id);
SELECT public.secure_tenant_table('public.issue_watchers','SELECT, INSERT, DELETE');
CREATE TABLE public.issue_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  issue_id uuid NOT NULL,
  user_id uuid NOT NULL,
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,issue_id,user_id)
);
CREATE INDEX issue_votes_by_user ON public.issue_votes(tenant_id,user_id,issue_id);
SELECT public.secure_tenant_table('public.issue_votes','SELECT, INSERT, DELETE');
ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('ASSIGNED','MENTIONED','WORKFLOW','APPROVAL','PARTICIPATING','WATCHING'));
