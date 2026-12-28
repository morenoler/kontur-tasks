-- Feedback is private to the owner of a registered source until a specific
-- revision and its audience have been approved. Quoted text is not copied.
CREATE TABLE public.feedback_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  owner_id uuid NOT NULL,
  UNIQUE(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.discovery_settings(tenant_id,project_id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.feedback_sources','SELECT, INSERT');
CREATE UNIQUE INDEX feedback_source_key ON public.feedback_sources
  (tenant_id,project_id,lower(name COLLATE pg_catalog."pg_c_utf8"));
CREATE INDEX feedback_source_owner ON public.feedback_sources(tenant_id,owner_id,project_id,id);

CREATE TABLE public.feedback_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  source_id uuid NOT NULL,
  external_key text NOT NULL CHECK(char_length(external_key) BETWEEN 1 AND 255),
  submitted_by uuid NOT NULL,
  import_fingerprint text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  approved_at timestamptz,
  UNIQUE(tenant_id,project_id,id),
  UNIQUE(tenant_id,project_id,source_id,external_key),
  FOREIGN KEY(tenant_id,project_id,source_id) REFERENCES public.feedback_sources(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,submitted_by) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.feedback_items','SELECT, INSERT, UPDATE');
CREATE INDEX feedback_inbox ON public.feedback_items(tenant_id,project_id,created_at DESC,id);

CREATE TABLE public.feedback_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  item_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  customer_id text NOT NULL CHECK(char_length(customer_id) BETWEEN 1 AND 160),
  author text NOT NULL CHECK(char_length(author) BETWEEN 1 AND 255),
  organization_id text NOT NULL CHECK(char_length(organization_id) BETWEEN 1 AND 160),
  organization text NOT NULL CHECK(char_length(organization) BETWEEN 1 AND 255),
  occurred_at timestamptz NOT NULL,
  body text NOT NULL CHECK(char_length(body) BETWEEN 1 AND 32000),
  UNIQUE(tenant_id,project_id,item_id,revision),
  FOREIGN KEY(tenant_id,project_id,item_id) REFERENCES public.feedback_items(tenant_id,project_id,id)
);
SELECT public.secure_tenant_table('public.feedback_revisions','SELECT, INSERT');
ALTER TABLE public.feedback_items ADD CONSTRAINT feedback_current_revision
  FOREIGN KEY(tenant_id,project_id,id,revision)
  REFERENCES public.feedback_revisions(tenant_id,project_id,item_id,revision)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE public.feedback_readers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  item_id uuid NOT NULL,
  user_id uuid NOT NULL,
  UNIQUE(tenant_id,item_id,user_id),
  FOREIGN KEY(tenant_id,item_id) REFERENCES public.feedback_items(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.feedback_readers','SELECT, INSERT, DELETE');
CREATE INDEX feedback_for_member ON public.feedback_readers(tenant_id,user_id,item_id);

CREATE TABLE public.feedback_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  created_by uuid NOT NULL,
  title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 255),
  UNIQUE(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.discovery_settings(tenant_id,project_id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.feedback_signals','SELECT, INSERT');
CREATE INDEX feedback_signal_stream ON public.feedback_signals(tenant_id,project_id,created_at DESC,id);

CREATE TABLE public.signal_excerpts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  signal_id uuid NOT NULL,
  item_id uuid NOT NULL,
  revision integer NOT NULL,
  start_offset integer NOT NULL CHECK(start_offset>=0),
  end_offset integer NOT NULL CHECK(end_offset>start_offset AND end_offset-start_offset<=4000),
  position integer NOT NULL CHECK(position>=0),
  UNIQUE(tenant_id,signal_id,position),
  UNIQUE(tenant_id,signal_id,item_id,revision,start_offset,end_offset),
  FOREIGN KEY(tenant_id,project_id,item_id,revision) REFERENCES public.feedback_revisions(tenant_id,project_id,item_id,revision),
  FOREIGN KEY(tenant_id,project_id,signal_id) REFERENCES public.feedback_signals(tenant_id,project_id,id)
);
SELECT public.secure_tenant_table('public.signal_excerpts','SELECT, INSERT');
CREATE INDEX feedback_excerpt_source ON public.signal_excerpts(tenant_id,item_id,revision,signal_id);

CREATE TABLE public.idea_signals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  idea_id uuid NOT NULL,
  signal_id uuid NOT NULL,
  UNIQUE(tenant_id,idea_id,signal_id),
  FOREIGN KEY(tenant_id,project_id,idea_id) REFERENCES public.ideas(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,signal_id) REFERENCES public.feedback_signals(tenant_id,project_id,id)
);
SELECT public.secure_tenant_table('public.idea_signals','SELECT, INSERT, DELETE');
CREATE INDEX feedback_ideas ON public.idea_signals(tenant_id,signal_id,idea_id);
