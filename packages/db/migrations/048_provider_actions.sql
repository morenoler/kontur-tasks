-- Preview parameters are stored separately from provider credentials. Text is
-- rendered again under the requesting user's live rights before dispatch.
ALTER TABLE public.release_note_previews ADD COLUMN request jsonb NOT NULL DEFAULT '{}'
 CHECK(jsonb_typeof(request)='object');

CREATE TABLE public.chat_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  inbound_id uuid NOT NULL,
  external_user text NOT NULL CHECK(length(external_user) BETWEEN 1 AND 255),
  user_id uuid NOT NULL,
  project_id uuid NOT NULL,
  message_id text NOT NULL CHECK(length(message_id) BETWEEN 1 AND 255),
  message_url text NOT NULL,
  message_text text NOT NULL CHECK(length(message_text) BETWEEN 1 AND 30000),
  issue_id uuid,
  UNIQUE(tenant_id,inbound_id),
  UNIQUE(tenant_id,connection_id,message_id,user_id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  FOREIGN KEY(tenant_id,inbound_id) REFERENCES public.inbound_events(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX pending_chat_by_recipient ON public.chat_proposals(tenant_id,user_id,id)
 WHERE issue_id IS NULL;
SELECT public.secure_tenant_table('public.chat_proposals', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.provider_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  project_id uuid NOT NULL,
  delivery_id uuid NOT NULL,
  preview_id uuid,
  issue_id uuid,
  destination text NOT NULL,
  operation text NOT NULL CHECK(operation IN ('DRAFT','NOTIFY')),
  result_url text,
  CHECK((operation='DRAFT')=(preview_id IS NOT NULL)),
  CHECK((operation='NOTIFY')=(issue_id IS NOT NULL)),
  UNIQUE(tenant_id,delivery_id),
  UNIQUE(tenant_id,preview_id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  FOREIGN KEY(tenant_id,delivery_id) REFERENCES public.deliveries(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY(tenant_id,preview_id) REFERENCES public.release_note_previews(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX provider_pending ON public.provider_deliveries(tenant_id,connection_id,delivery_id);
SELECT public.secure_tenant_table('public.provider_deliveries', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.external_issue_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  external_id text NOT NULL CHECK(length(external_id) BETWEEN 1 AND 255),
  kind text NOT NULL CHECK(kind IN ('PAGE','MESSAGE')),
  url text NOT NULL,
  title text NOT NULL CHECK(length(title) BETWEEN 1 AND 255),
  UNIQUE(tenant_id,issue_id,connection_id,kind,external_id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX issue_provider_links ON public.external_issue_links(tenant_id,issue_id,id);
SELECT public.secure_tenant_table('public.external_issue_links', 'SELECT, INSERT, UPDATE, DELETE');

-- A service action must resolve the external person against the tenant again.
-- Removing the mapping immediately blocks the corresponding chat actions.
DO $grant$
BEGIN
 EXECUTE format('GRANT DELETE ON TABLE public.external_mappings TO %I',current_setting('kontur.migration_role'));
END $grant$;
