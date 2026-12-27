-- PostgreSQL 17 built-in Unicode case mapping also works in a cluster initialized with locale C.
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

CREATE TABLE public.issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  key text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$'),
  type_id uuid NOT NULL,
  status_id uuid NOT NULL,
  resolution_id uuid,
  summary text COLLATE pg_catalog."pg_c_utf8" NOT NULL CHECK (summary = btrim(summary) AND length(summary) BETWEEN 1 AND 255),
  description text COLLATE pg_catalog."pg_c_utf8" NOT NULL DEFAULT '',
  creator_id uuid NOT NULL,
  reporter_id uuid NOT NULL,
  assignee_id uuid,
  priority_id uuid NOT NULL,
  security_level_id uuid CONSTRAINT issues_security_future CHECK (security_level_id IS NULL),
  parent_id uuid CHECK (parent_id <> id),
  workflow_version_id uuid NOT NULL,
  resolved_at timestamptz,
  flagged boolean NOT NULL DEFAULT false,
  start_date date,
  due_date date,
  points numeric(12,2) CHECK (points >= 0 AND points <> 'NaN'::numeric),
  original_seconds bigint CHECK (original_seconds >= 0),
  remaining_seconds bigint CHECK (remaining_seconds >= 0),
  archived_at timestamptz,
  deleted_at timestamptz,
  search_document tsvector GENERATED ALWAYS AS (
    to_tsvector('simple'::regconfig,
      lower((key || ' ' || summary || ' ' || description) COLLATE pg_catalog."pg_c_utf8"))
  ) STORED,
  CHECK (start_date <= due_date),
  CHECK ((resolution_id IS NULL) = (resolved_at IS NULL)),
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, type_id) REFERENCES public.issue_types(tenant_id, id),
  FOREIGN KEY (tenant_id, status_id) REFERENCES public.statuses(tenant_id, id),
  FOREIGN KEY (tenant_id, resolution_id) REFERENCES public.resolutions(tenant_id, id),
  FOREIGN KEY (tenant_id, priority_id) REFERENCES public.priorities(tenant_id, id),
  FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES public.workflow_versions(tenant_id, id),
  FOREIGN KEY (tenant_id, creator_id) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, reporter_id) REFERENCES public.memberships(tenant_id, user_id),
  FOREIGN KEY (tenant_id, assignee_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, project_id, id),
  CONSTRAINT issues_local_parent FOREIGN KEY (tenant_id, project_id, parent_id)
    REFERENCES public.issues(tenant_id, project_id, id) DEFERRABLE INITIALLY IMMEDIATE,
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, id)
);
CREATE INDEX issues_board ON public.issues(tenant_id, project_id, status_id, updated_at DESC, id)
  WHERE archived_at IS NULL AND deleted_at IS NULL;
CREATE INDEX issues_assignee ON public.issues(tenant_id, assignee_id, due_date, id)
  WHERE archived_at IS NULL AND deleted_at IS NULL;
CREATE INDEX issues_project_active ON public.issues(tenant_id, project_id, updated_at DESC, id)
  WHERE archived_at IS NULL AND deleted_at IS NULL;
CREATE INDEX issues_parent ON public.issues(tenant_id, parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX issues_document_gin ON public.issues USING gin(search_document);
CREATE INDEX issues_summary_trgm ON public.issues USING gin(lower(summary) public.gin_trgm_ops);
SELECT public.secure_tenant_table('public.issues', 'SELECT, INSERT, UPDATE');

-- A current key is bound to the exact issue. Retired keys and pre-reserved
-- numbers have no current_issue_id and cannot be allocated by a second INSERT.
CREATE TABLE public.issue_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  key text NOT NULL CHECK (key ~ '^[A-Z][A-Z0-9]{1,9}-[1-9][0-9]*$'),
  issue_id uuid,
  is_current boolean NOT NULL DEFAULT true,
  current_issue_id uuid GENERATED ALWAYS AS (CASE WHEN is_current THEN issue_id END) STORED,
  CHECK (NOT is_current OR issue_id IS NOT NULL),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES public.issues(tenant_id, id),
  UNIQUE (tenant_id, key),
  UNIQUE (tenant_id, current_issue_id),
  UNIQUE (tenant_id, current_issue_id, key),
  UNIQUE (tenant_id, id)
);
CREATE INDEX issue_keys_lookup ON public.issue_keys(tenant_id, issue_id) WHERE issue_id IS NOT NULL;
SELECT public.secure_tenant_table('public.issue_keys', 'SELECT, INSERT, UPDATE');

ALTER TABLE public.issues ADD CONSTRAINT issues_current_key
  FOREIGN KEY (tenant_id, id, key) REFERENCES public.issue_keys(tenant_id, current_issue_id, key)
  DEFERRABLE INITIALLY DEFERRED;

CREATE FUNCTION public.protect_issue_key() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog
AS $$
BEGIN
  IF NEW.key <> OLD.key OR NEW.tenant_id <> OLD.tenant_id
    OR (NEW.issue_id IS NOT NULL AND NEW.issue_id IS DISTINCT FROM OLD.issue_id)
    OR (NEW.is_current AND NOT OLD.is_current) THEN
    RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'ISSUE_KEY_RESERVED';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.protect_issue_key() FROM PUBLIC;
CREATE TRIGGER protect_issue_key BEFORE UPDATE ON public.issue_keys
FOR EACH ROW EXECUTE FUNCTION public.protect_issue_key();

CREATE TABLE public.issue_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  issue_id uuid NOT NULL,
  issue_version bigint NOT NULL CHECK (issue_version > 0),
  actor_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  kind text NOT NULL,
  before_data jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(before_data) = 'object'),
  after_data jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(after_data) = 'object'),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES public.issues(tenant_id, id),
  FOREIGN KEY (tenant_id, actor_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, issue_id, issue_version),
  UNIQUE (tenant_id, id)
);
CREATE INDEX issue_changes_timeline ON public.issue_changes(tenant_id, issue_id, occurred_at DESC, id DESC);
SELECT public.secure_tenant_table('public.issue_changes', 'SELECT, INSERT');

CREATE TABLE public.issue_labels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  issue_id uuid NOT NULL,
  label text COLLATE pg_catalog."pg_c_utf8" NOT NULL CHECK (length(label) BETWEEN 1 AND 64 AND label !~ '[[:space:]]'),
  FOREIGN KEY (tenant_id, issue_id) REFERENCES public.issues(tenant_id, id),
  UNIQUE (tenant_id, id)
);
CREATE UNIQUE INDEX issue_label_unique ON public.issue_labels(tenant_id, issue_id, lower(label));
CREATE INDEX issue_label_projects ON public.issue_labels(tenant_id, lower(label), issue_id);
SELECT public.secure_tenant_table('public.issue_labels', 'SELECT, INSERT, UPDATE, DELETE');

ALTER TABLE public.favorites
  ALTER COLUMN project_id DROP NOT NULL,
  ADD COLUMN issue_id uuid,
  ADD CONSTRAINT favorites_target CHECK (num_nonnulls(project_id, issue_id) = 1),
  ADD FOREIGN KEY (tenant_id, issue_id) REFERENCES public.issues(tenant_id, id),
  ADD UNIQUE (tenant_id, user_id, issue_id);

ALTER TABLE public.recent_items
  ALTER COLUMN project_id DROP NOT NULL,
  ADD COLUMN issue_id uuid,
  ADD CONSTRAINT recent_items_target CHECK (num_nonnulls(project_id, issue_id) = 1),
  ADD FOREIGN KEY (tenant_id, issue_id) REFERENCES public.issues(tenant_id, id),
  ADD UNIQUE (tenant_id, user_id, issue_id);
