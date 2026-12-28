-- Service credentials and signing keys are encrypted before storage. The key
-- itself belongs to the deployment, not to the database or a tenant profile.

CREATE TABLE public.personal_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  digest text NOT NULL UNIQUE CHECK (digest ~ '^[0-9a-f]{64}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 2 AND scopes <@ ARRAY['read','write']),
  expires_at timestamptz NOT NULL CHECK(expires_at>created_at),
  revoked_at timestamptz,
  FOREIGN KEY (tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX personal_tokens_owner ON public.personal_tokens(tenant_id,user_id,id);
SELECT public.secure_tenant_table('public.personal_tokens', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.connection_secrets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  sealed text NOT NULL CHECK (length(sealed)>40),
  UNIQUE (tenant_id,id)
);
SELECT public.secure_tenant_table('public.connection_secrets', 'SELECT, INSERT, DELETE');

CREATE TABLE public.connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  owner_id uuid NOT NULL,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  provider text NOT NULL CHECK(provider IN ('WEBHOOK','GITHUB','GITLAB','SLACK','TEAMS','CONFLUENCE','SHEETS')),
  state text NOT NULL DEFAULT 'ACTIVE' CHECK(state IN ('ACTIVE','REVOKED')),
  external_account text NOT NULL CHECK (length(btrim(external_account)) BETWEEN 1 AND 255),
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 3 AND scopes <@ ARRAY['read','write','send']),
  project_scope uuid[] NOT NULL CHECK(cardinality(project_scope) BETWEEN 1 AND 100 AND array_position(project_scope,NULL) IS NULL),
  reader_ids uuid[] NOT NULL DEFAULT '{}' CHECK(cardinality(reader_ids)<=500 AND array_position(reader_ids,NULL) IS NULL),
  endpoint_origin text,
  secret_ref uuid UNIQUE,
  last_sync_at timestamptz,
  max_age_minutes integer NOT NULL DEFAULT 1440 CHECK(max_age_minutes BETWEEN 1 AND 525600),
  input_sequence bigint NOT NULL DEFAULT 0,
  CHECK((state='ACTIVE')=(secret_ref IS NOT NULL)),
  FOREIGN KEY (tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,secret_ref) REFERENCES public.connection_secrets(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX active_connections ON public.connections(tenant_id,provider,id) WHERE state='ACTIVE';
CREATE INDEX connection_scope ON public.connections USING gin(project_scope) WHERE state='ACTIVE';
SELECT public.secure_tenant_table('public.connections', 'SELECT, INSERT, UPDATE');

-- Validate every UUID in a tenant-owned scope. Only soft archival is
-- supported for projects and memberships. Live access is rechecked on use.
CREATE FUNCTION public.check_connection_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
 IF cardinality(NEW.project_scope) <> (SELECT count(*) FROM public.projects p
     WHERE p.tenant_id=NEW.tenant_id AND p.id=ANY(NEW.project_scope))
    OR cardinality(NEW.reader_ids) <> (SELECT count(*) FROM public.memberships m
     WHERE m.tenant_id=NEW.tenant_id AND m.user_id=ANY(NEW.reader_ids)) THEN
     RAISE EXCEPTION 'Invalid connection scope' USING ERRCODE='23503';
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER connection_scope_check BEFORE INSERT OR UPDATE OF tenant_id,project_scope,reader_ids
 ON public.connections FOR EACH ROW EXECUTE FUNCTION public.check_connection_scope();

-- The only lookup before an inbound request selects its tenant. This cannot
-- be used to list connections, acquire a signing key or supply a tenant id.
CREATE FUNCTION public.hook_route(connection uuid)
RETURNS uuid LANGUAGE sql SECURITY DEFINER STABLE SET search_path=pg_catalog AS $fn$
 SELECT c.tenant_id FROM public.connections c JOIN public.tenants t ON t.id=c.tenant_id
 WHERE c.id=connection AND c.state='ACTIVE' AND t.state='ACTIVE'
$fn$;
REVOKE ALL ON FUNCTION public.hook_route(uuid) FROM PUBLIC;
DO $grant$
BEGIN
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.hook_route(uuid) TO %I',current_setting('kontur.migration_role'));
END $grant$;

CREATE TABLE public.external_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  kind text NOT NULL,
  external_id text NOT NULL CHECK(length(external_id) BETWEEN 1 AND 255),
  local_id uuid NOT NULL,
  source_revision bigint NOT NULL CHECK(source_revision>0),
  UNIQUE (tenant_id,connection_id,kind,external_id),
  FOREIGN KEY (tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX external_local ON public.external_mappings(tenant_id,connection_id,local_id);
SELECT public.secure_tenant_table('public.external_mappings', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.inbound_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  external_id text NOT NULL CHECK(length(external_id) BETWEEN 1 AND 255),
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL DEFAULT 'ACCEPTED' CHECK(state IN ('ACCEPTED','APPLIED','IGNORED')),
  UNIQUE (tenant_id,connection_id,external_id),
  FOREIGN KEY (tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  UNIQUE (tenant_id,id)
);
SELECT public.secure_tenant_table('public.inbound_events', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.webhook_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  events text[] NOT NULL CHECK(cardinality(events)>0),
  message_version integer NOT NULL CHECK(message_version=1),
  active boolean NOT NULL DEFAULT true,
  filter_id uuid,
  UNIQUE(tenant_id,id,connection_id),
  FOREIGN KEY (tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  FOREIGN KEY (tenant_id,filter_id) REFERENCES public.filters(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX webhook_connection ON public.webhook_subscriptions(tenant_id,connection_id) WHERE active;
CREATE INDEX webhook_filter ON public.webhook_subscriptions(tenant_id,filter_id);
CREATE INDEX webhook_events ON public.webhook_subscriptions USING gin(events) WHERE active;
SELECT public.secure_tenant_table('public.webhook_subscriptions', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.webhook_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  subscription_id uuid NOT NULL,
  event_id uuid NOT NULL,
  UNIQUE (tenant_id,event_id,subscription_id),
  FOREIGN KEY (tenant_id,subscription_id) REFERENCES public.webhook_subscriptions(tenant_id,id),
  FOREIGN KEY (tenant_id,event_id) REFERENCES public.outbox_events(tenant_id,id),
  UNIQUE (tenant_id,id)
);
SELECT public.secure_tenant_table('public.webhook_candidates', 'SELECT, INSERT, DELETE');

-- Select only subscriptions already present at the commit that emitted the
-- event. A later subscription cannot receive historical private messages.
CREATE FUNCTION public.pick_hook_subscriptions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
DECLARE names text[] := ARRAY[NEW.event_type];
BEGIN
 IF NEW.event_type='issue.updated' AND (NEW.payload->'fields') ? 'assignee_id'
 THEN names:=array_append(names,'issue.assigned'); END IF;
 INSERT INTO public.webhook_candidates(tenant_id,event_id,subscription_id)
   SELECT h.tenant_id,NEW.id,h.id
   FROM public.webhook_subscriptions h
   JOIN public.connections c ON c.tenant_id=h.tenant_id AND c.id=h.connection_id
   WHERE h.tenant_id=NEW.tenant_id AND h.active AND h.events && names AND c.state='ACTIVE';
 IF FOUND THEN
   INSERT INTO public.deliveries(tenant_id,event_id,consumer)
   VALUES(NEW.tenant_id,NEW.id,'webhook-expand');
 END IF;
 RETURN NEW;
END $fn$;
CREATE TRIGGER capture_hook_subscriptions AFTER INSERT ON public.outbox_events
 FOR EACH ROW WHEN(NEW.event_type IN ('issue.created','issue.updated','issue.transitioned','issue.assigned','comment.created','release.published','delivery.received'))
 EXECUTE FUNCTION public.pick_hook_subscriptions();

-- Retiring a filter can never turn a filtered webhook into an unfiltered one.
CREATE FUNCTION public.retire_filtered_hooks() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $fn$
BEGIN
 UPDATE public.webhook_subscriptions SET filter_id=NULL,active=false,
   version=version+1,updated_at=clock_timestamp()
 WHERE tenant_id=OLD.tenant_id AND filter_id=OLD.id;
 RETURN OLD;
END $fn$;
CREATE TRIGGER retire_filtered_hooks BEFORE DELETE ON public.filters
 FOR EACH ROW EXECUTE FUNCTION public.retire_filtered_hooks();

CREATE TABLE public.integration_dispatches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  subscription_id uuid,
  source_event_id uuid,
  delivery_id uuid NOT NULL,
  action_id uuid,
  subject_id uuid NOT NULL,
  project_id uuid NOT NULL,
  issue_id uuid,
  body jsonb NOT NULL CHECK(jsonb_typeof(body)='object'),
  CHECK((action_id IS NULL)=(subscription_id IS NOT NULL AND source_event_id IS NOT NULL)),
  UNIQUE(tenant_id,delivery_id),
  UNIQUE(tenant_id,subscription_id,source_event_id),
  UNIQUE(tenant_id,action_id),
  FOREIGN KEY(tenant_id,subject_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  FOREIGN KEY(tenant_id,delivery_id) REFERENCES public.deliveries(tenant_id,id),
  FOREIGN KEY(tenant_id,subscription_id,connection_id) REFERENCES public.webhook_subscriptions(tenant_id,id,connection_id),
  FOREIGN KEY(tenant_id,source_event_id) REFERENCES public.outbox_events(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX webhook_dispatches ON public.integration_dispatches(tenant_id,subscription_id,delivery_id);
CREATE INDEX connection_dispatches ON public.integration_dispatches(tenant_id,connection_id,delivery_id);
SELECT public.secure_tenant_table('public.integration_dispatches', 'SELECT, INSERT');

CREATE TABLE public.integration_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivery_id uuid NOT NULL,
  attempt integer NOT NULL CHECK(attempt>0),
  status integer,
  code text NOT NULL,
  FOREIGN KEY(tenant_id,delivery_id) REFERENCES public.deliveries(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX integration_attempt_log ON public.integration_attempts(tenant_id,delivery_id,created_at,id);
SELECT public.secure_tenant_table('public.integration_attempts', 'SELECT, INSERT');

CREATE TABLE public.extension_installs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  installed_by uuid NOT NULL,
  manifest jsonb NOT NULL CHECK(jsonb_typeof(manifest)='object' AND manifest ? 'id'),
  grants text[] NOT NULL,
  state text NOT NULL DEFAULT 'ACTIVE' CHECK(state IN ('ACTIVE','REVOKED')),
  FOREIGN KEY (tenant_id,installed_by) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE (tenant_id,id)
);
CREATE UNIQUE INDEX one_extension ON public.extension_installs(tenant_id,(manifest->>'id')) WHERE state='ACTIVE';
SELECT public.secure_tenant_table('public.extension_installs', 'SELECT, INSERT, UPDATE');

-- DevOps object identity includes the repository connection. External ids may
-- legitimately repeat in other repositories or organizations.

CREATE TABLE public.dev_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  project_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('BRANCH','COMMIT','PULL_REQUEST','BUILD','DEPLOYMENT','FEATURE_FLAG')),
  external_id text NOT NULL CHECK(length(external_id) BETWEEN 1 AND 255),
  revision bigint NOT NULL CHECK(revision>0),
  state text NOT NULL,
  url text NOT NULL,
  service text,
  environment text,
  occurred_at timestamptz NOT NULL,
  completed_at timestamptz,
  metadata jsonb NOT NULL CHECK(jsonb_typeof(metadata)='object'),
  UNIQUE(tenant_id,connection_id,kind,external_id),
  UNIQUE(tenant_id,connection_id,project_id,id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX dev_delivery_window ON public.dev_objects(tenant_id,project_id,service,environment,completed_at,id)
 WHERE kind='DEPLOYMENT' AND state='SUCCESS';
SELECT public.secure_tenant_table('public.dev_objects', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.dev_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  delivery_id text NOT NULL CHECK(length(delivery_id) BETWEEN 1 AND 255),
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  state text NOT NULL CHECK(state IN ('APPLIED','IGNORED')),
  object_id uuid NOT NULL,
  project_id uuid NOT NULL,
  UNIQUE(tenant_id,connection_id,delivery_id),
  FOREIGN KEY(tenant_id,connection_id,project_id,object_id)
   REFERENCES public.dev_objects(tenant_id,connection_id,project_id,id),
  UNIQUE (tenant_id,id)
);
SELECT public.secure_tenant_table('public.dev_deliveries', 'SELECT, INSERT');

CREATE TABLE public.dev_references (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  project_id uuid NOT NULL,
  from_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('COMMIT','BUILD')),
  external_id text NOT NULL,
  UNIQUE(tenant_id,from_id,kind,external_id),
  FOREIGN KEY(tenant_id,connection_id,project_id,from_id)
   REFERENCES public.dev_objects(tenant_id,connection_id,project_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX dev_late_ref ON public.dev_references(tenant_id,connection_id,project_id,kind,external_id);
SELECT public.secure_tenant_table('public.dev_references', 'SELECT, INSERT, DELETE');

CREATE TABLE public.dev_object_edges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  connection_id uuid NOT NULL,
  project_id uuid NOT NULL,
  from_id uuid NOT NULL,
  to_id uuid NOT NULL,
  relation text NOT NULL CHECK(relation IN ('COMMIT','BUILD')),
  CHECK(from_id<>to_id),
  UNIQUE(tenant_id,from_id,to_id,relation),
  FOREIGN KEY(tenant_id,connection_id,project_id,from_id)
   REFERENCES public.dev_objects(tenant_id,connection_id,project_id,id),
  FOREIGN KEY(tenant_id,connection_id,project_id,to_id)
   REFERENCES public.dev_objects(tenant_id,connection_id,project_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX dev_reverse_edges ON public.dev_object_edges(tenant_id,to_id,from_id);
SELECT public.secure_tenant_table('public.dev_object_edges', 'SELECT, INSERT, DELETE');

CREATE TABLE public.dev_issue_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  dev_object_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  UNIQUE(tenant_id,dev_object_id,issue_id),
  FOREIGN KEY(tenant_id,dev_object_id) REFERENCES public.dev_objects(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX issue_development ON public.dev_issue_links(tenant_id,issue_id,dev_object_id);
SELECT public.secure_tenant_table('public.dev_issue_links', 'SELECT, INSERT, DELETE');

CREATE TABLE public.release_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  fields text[] NOT NULL CHECK(cardinality(fields)>0),
  group_by text NOT NULL CHECK(group_by IN ('TYPE','NONE')),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE UNIQUE INDEX release_template_names ON public.release_templates(tenant_id,project_id,lower(btrim(name)));
SELECT public.secure_tenant_table('public.release_templates', 'SELECT, INSERT, UPDATE');

CREATE TABLE public.release_note_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  release_id uuid NOT NULL,
  user_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  destination text NOT NULL,
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,release_id) REFERENCES public.releases(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,connection_id) REFERENCES public.connections(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX expired_note_previews ON public.release_note_previews(tenant_id,expires_at);
SELECT public.secure_tenant_table('public.release_note_previews', 'SELECT, INSERT, DELETE');
