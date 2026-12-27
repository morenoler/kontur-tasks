CREATE TABLE public.comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  issue_id uuid NOT NULL,
  author_id uuid NOT NULL,
  parent_id uuid CHECK (parent_id <> id),
  body text NOT NULL,
  visibility text NOT NULL DEFAULT 'SHARED' CHECK (visibility IN ('SHARED','INTERNAL')),
  edited_at timestamptz,
  deleted_at timestamptz,
  CHECK ((deleted_at IS NULL AND length(body) BETWEEN 1 AND 30000 AND length(btrim(body)) > 0)
    OR (deleted_at IS NOT NULL AND body = '')),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES public.issues(tenant_id, id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, issue_id, id),
  FOREIGN KEY (tenant_id, issue_id, parent_id) REFERENCES public.comments(tenant_id, issue_id, id),
  UNIQUE (tenant_id, id)
);
CREATE INDEX comments_timeline ON public.comments(tenant_id, issue_id, created_at, id);
CREATE INDEX comments_thread ON public.comments(tenant_id, issue_id, parent_id) WHERE parent_id IS NOT NULL;
SELECT public.secure_tenant_table('public.comments', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.comment_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  issue_id uuid NOT NULL,
  author_id uuid NOT NULL,
  body text NOT NULL CHECK (length(body) BETWEEN 1 AND 30000),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES public.issues(tenant_id, id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, issue_id, author_id),
  UNIQUE (tenant_id, id)
);
SELECT public.secure_tenant_table('public.comment_drafts', 'SELECT, INSERT, UPDATE, DELETE');

CREATE TABLE public.notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  event_id uuid NOT NULL,
  user_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  comment_id uuid,
  kind text NOT NULL CHECK (kind IN ('ASSIGNED','MENTIONED')),
  channel text NOT NULL DEFAULT 'IN_APP' CHECK (channel = 'IN_APP'),
  read boolean NOT NULL DEFAULT false,
  FOREIGN KEY (tenant_id, event_id) REFERENCES public.outbox_events(tenant_id, id),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES public.issues(tenant_id, id),
  FOREIGN KEY (tenant_id, issue_id, comment_id) REFERENCES public.comments(tenant_id, issue_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, event_id, user_id, channel),
  UNIQUE (tenant_id, id)
);
CREATE INDEX notifications_timeline ON public.notifications(tenant_id, user_id, created_at DESC, id DESC);
CREATE INDEX notifications_unread ON public.notifications(tenant_id, user_id, created_at DESC, id DESC) WHERE NOT read;
SELECT public.secure_tenant_table('public.notifications', 'SELECT, INSERT, UPDATE');
