-- Automation actors participate in ordinary project authorization. They have
-- no usable password, verified email or route through password recovery.
ALTER TABLE public.users ADD COLUMN rule_service boolean NOT NULL DEFAULT false,
  ADD CHECK (NOT rule_service OR (password_hash='!' AND email_verified_at IS NULL));
CREATE TABLE public.rule_agents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,project_id),
  UNIQUE (tenant_id,user_id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY (tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.rule_agents','SELECT, INSERT');

CREATE TABLE public.rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  owner_id uuid NOT NULL,
  state text NOT NULL DEFAULT 'DRAFT' CHECK(state IN ('DRAFT','ENABLED','DISABLED')),
  revision integer NOT NULL DEFAULT 1 CHECK(revision>0),
  next_at timestamptz,
  UNIQUE (tenant_id,id),
  FOREIGN KEY (tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX rules_due ON public.rules(tenant_id,next_at,id) WHERE state='ENABLED' AND next_at IS NOT NULL;
CREATE INDEX rules_owner ON public.rules(tenant_id,owner_id,id);
SELECT public.secure_tenant_table('public.rules','SELECT, INSERT, UPDATE');

-- A run can only refer to the immutable actor and graph of its exact revision.
CREATE TABLE public.rule_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  rule_id uuid NOT NULL,
  revision integer NOT NULL CHECK(revision>0),
  actor_id uuid NOT NULL,
  definition jsonb NOT NULL CHECK (
    jsonb_typeof(definition)='object' AND definition ?& ARRAY['name','scope','trigger','nodes','actor_id']
    AND jsonb_array_length(definition->'nodes') BETWEEN 1 AND 50
    AND definition->>'actor_id'=actor_id::text
  ),
  trigger_event text GENERATED ALWAYS AS (definition#>>'{trigger,event}') STORED NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,rule_id,revision),
  UNIQUE (tenant_id,rule_id,revision,actor_id),
  FOREIGN KEY (tenant_id,rule_id) REFERENCES public.rules(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);
ALTER TABLE public.rules ADD CONSTRAINT current_rule_revision
  FOREIGN KEY (tenant_id,id,revision) REFERENCES public.rule_versions(tenant_id,rule_id,revision)
  DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX rule_triggers ON public.rule_versions(tenant_id,trigger_event,rule_id,revision);
SELECT public.secure_tenant_table('public.rule_versions','SELECT, INSERT');

-- Confirmed project scopes are explicit even for organization-wide rules.
-- New projects must be confirmed before a rule can act there.
CREATE TABLE public.rule_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  rule_id uuid NOT NULL,
  revision integer NOT NULL,
  project_id uuid NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,rule_id,revision,project_id),
  FOREIGN KEY (tenant_id,rule_id,revision) REFERENCES public.rule_versions(tenant_id,rule_id,revision),
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
CREATE INDEX rules_by_project ON public.rule_projects(tenant_id,project_id,rule_id,revision);
SELECT public.secure_tenant_table('public.rule_projects','SELECT, INSERT');

CREATE TABLE public.rule_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  rule_id uuid NOT NULL,
  revision integer NOT NULL,
  actor_id uuid NOT NULL,
  initiator_id uuid,
  project_id uuid,
  issue_id uuid,
  event_id uuid,
  scheduled_at timestamptz,
  missed_from timestamptz,
  state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN
    ('QUEUED','RUNNING','SUCCEEDED','FAILED','LIMIT_EXCEEDED','STOPPED','UNKNOWN')),
  error_code text,
  finished_at timestamptz,
  actions integer NOT NULL DEFAULT 0 CHECK(actions BETWEEN 0 AND 1000),
  elapsed_ms integer NOT NULL DEFAULT 0 CHECK(elapsed_ms>=0),
  sequence integer NOT NULL DEFAULT 0 CHECK(sequence>=0),
  next_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ancestry uuid[] NOT NULL CHECK(cardinality(ancestry) BETWEEN 1 AND 6),
  -- Only node and issue IDs are persisted, never task descriptions or field values.
  stack jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(stack)='array'),
  target_position integer NOT NULL DEFAULT 0 CHECK(target_position>=0),
  initialized boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,rule_id,revision,event_id),
  UNIQUE (tenant_id,rule_id,revision,scheduled_at),
  FOREIGN KEY (tenant_id,rule_id,revision,actor_id) REFERENCES public.rule_versions(tenant_id,rule_id,revision,actor_id),
  FOREIGN KEY (tenant_id,rule_id,revision,project_id) REFERENCES public.rule_projects(tenant_id,rule_id,revision,project_id),
  FOREIGN KEY (tenant_id,initiator_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,event_id) REFERENCES public.outbox_events(tenant_id,id)
);
CREATE INDEX rule_run_queue ON public.rule_runs(tenant_id,next_at,id) WHERE state IN ('QUEUED','RUNNING');
CREATE INDEX rule_run_history ON public.rule_runs(tenant_id,rule_id,created_at DESC,id DESC);
SELECT public.secure_tenant_table('public.rule_runs','SELECT, INSERT, UPDATE');

-- A schedule captures its ordered selection in one statement. Paging later
-- uses ordinal, never a new live search with a moving OFFSET.
CREATE TABLE public.rule_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  run_id uuid NOT NULL,
  position integer NOT NULL CHECK(position>0),
  issue_id uuid NOT NULL,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,run_id,position),
  UNIQUE (tenant_id,run_id,issue_id),
  FOREIGN KEY (tenant_id,run_id) REFERENCES public.rule_runs(tenant_id,id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id)
);
SELECT public.secure_tenant_table('public.rule_targets','SELECT, INSERT');

CREATE TABLE public.rule_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  run_id uuid NOT NULL,
  sequence integer NOT NULL CHECK(sequence>0),
  node_id text NOT NULL CHECK(length(node_id) BETWEEN 1 AND 64),
  -- A non-issue action uses the explicit nil UUID, not nullable uniqueness.
  branch_target_id uuid NOT NULL,
  issue_id uuid,
  iteration integer NOT NULL CHECK(iteration>0),
  kind text NOT NULL,
  state text NOT NULL CHECK(state IN ('SUCCEEDED','SKIPPED','FAILED','UNKNOWN','WAITING')),
  detail text NOT NULL CHECK(length(detail) BETWEEN 1 AND 160),
  delivery_id uuid,
  CHECK(branch_target_id=coalesce(issue_id,'00000000-0000-0000-0000-000000000000'::uuid)),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,run_id,sequence),
  UNIQUE (tenant_id,run_id,node_id,branch_target_id,iteration),
  FOREIGN KEY (tenant_id,run_id) REFERENCES public.rule_runs(tenant_id,id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id)
);
SELECT public.secure_tenant_table('public.rule_steps','SELECT, INSERT, UPDATE');

CREATE TABLE public.issue_recurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  issue_id uuid NOT NULL,
  current_issue_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  configuration jsonb NOT NULL CHECK(jsonb_typeof(configuration)='object'),
  next_at timestamptz,
  completion_id uuid,
  active boolean NOT NULL DEFAULT true,
  error_code text,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,issue_id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,current_issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,completion_id) REFERENCES public.outbox_events(tenant_id,id),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX recurrence_due ON public.issue_recurrences(tenant_id,next_at,id) WHERE active;
CREATE INDEX recurrence_completion ON public.issue_recurrences(tenant_id,current_issue_id) WHERE active;
SELECT public.secure_tenant_table('public.issue_recurrences','SELECT, INSERT, UPDATE');

CREATE TABLE public.rule_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  recurrence_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  scheduled_at timestamptz NOT NULL,
  completion_id uuid,
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,recurrence_id,scheduled_at),
  UNIQUE (tenant_id,recurrence_id,completion_id),
  FOREIGN KEY (tenant_id,recurrence_id) REFERENCES public.issue_recurrences(tenant_id,id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,completion_id) REFERENCES public.outbox_events(tenant_id,id)
);
SELECT public.secure_tenant_table('public.rule_occurrences','SELECT, INSERT');

-- Capture the exact revision at event commit. The trigger never executes
-- a rule, sends requests, or trusts project/tenant identifiers from a client.
-- Issue before/after data stays in issue_changes, keyed by aggregate version.
CREATE FUNCTION public.schedule_automation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  org uuid := NEW.tenant_id;
  origin uuid := nullif(current_setting('app.rule_run_id',true),'')::uuid;
  chain uuid[] := '{}';
  project uuid;
  target uuid;
  event_name text := CASE WHEN NEW.event_type='hook.received' THEN 'webhook.received' ELSE NEW.event_type END;
BEGIN
  IF NEW.event_type='issue.transitioned' THEN
    UPDATE public.issue_recurrences ar SET completion_id=NEW.id,
      version=ar.version+1,updated_at=clock_timestamp()
      WHERE ar.tenant_id=org AND ar.active AND ar.current_issue_id=NEW.aggregate_id
        AND ar.completion_id IS NULL AND ar.next_at IS NULL AND ar.error_code IS NULL
        AND ar.configuration->>'mode'='COMPLETION' AND ar.configuration->>'paused'='false'
        AND EXISTS (
          SELECT FROM public.issues i JOIN public.statuses st ON st.tenant_id=i.tenant_id AND st.id=i.status_id
            WHERE i.tenant_id=org AND i.id=NEW.aggregate_id AND st.category='DONE'
        );
  END IF;
  IF NOT EXISTS (SELECT FROM public.rule_versions v WHERE v.tenant_id=org AND v.trigger_event=event_name) THEN
    RETURN NULL;
  END IF;
  IF NEW.event_type IN ('issue.created','issue.updated','issue.transitioned') THEN
    target:=NEW.aggregate_id;
  ELSIF NEW.event_type='comment.created' THEN
    SELECT c.issue_id INTO target FROM public.comments c WHERE c.tenant_id=org AND c.id=NEW.aggregate_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSIF NEW.event_type='release.published' THEN
    SELECT r.project_id INTO project FROM public.releases r WHERE r.tenant_id=org AND r.id=NEW.aggregate_id;
  ELSE
    -- Inbound adapters resolve both identifiers before emitting the event.
    SELECT p.id INTO project FROM public.projects p
      WHERE p.tenant_id=org AND p.id::text=NEW.payload->>'project_id';
    IF project IS NULL THEN RETURN NULL; END IF;
    IF NEW.payload->>'issue_id' IS NOT NULL THEN
      SELECT i.id INTO target FROM public.issues i
        WHERE i.tenant_id=org AND i.project_id=project AND i.id::text=NEW.payload->>'issue_id';
      IF target IS NULL THEN RETURN NULL; END IF;
    END IF;
  END IF;
  IF target IS NOT NULL THEN
    SELECT i.project_id INTO project FROM public.issues i WHERE i.tenant_id=org AND i.id=target;
  END IF;
  IF project IS NULL THEN RETURN NULL; END IF;
  IF origin IS NOT NULL THEN
    SELECT r.ancestry INTO STRICT chain FROM public.rule_runs r WHERE r.tenant_id=org AND r.id=origin;
  END IF;
  INSERT INTO public.rule_runs (
    tenant_id,rule_id,revision,actor_id,initiator_id,issue_id,event_id,project_id,
    ancestry,state,error_code,finished_at
  )
    SELECT org,r.id,r.revision,v.actor_id,NEW.actor_id,target,NEW.id,project,
      array_append(chain,r.id),
      CASE WHEN r.id=ANY(chain) OR cardinality(chain)>=5 THEN 'STOPPED' ELSE 'QUEUED' END,
      CASE WHEN r.id=ANY(chain) THEN 'RULE_CYCLE' WHEN cardinality(chain)>=5 THEN 'CHAIN_LIMIT' END,
      CASE WHEN r.id=ANY(chain) OR cardinality(chain)>=5 THEN clock_timestamp() END
    FROM public.rules r
    JOIN public.rule_versions v ON v.tenant_id=r.tenant_id AND v.rule_id=r.id AND v.revision=r.revision
    JOIN public.rule_projects p ON p.tenant_id=r.tenant_id AND p.rule_id=r.id AND p.revision=r.revision
    WHERE r.tenant_id=org AND r.state='ENABLED' AND p.project_id=project AND v.trigger_event=event_name
      AND (origin IS NULL OR v.definition->>'allow_chaining'='true')
    ON CONFLICT (tenant_id,rule_id,revision,event_id) DO NOTHING;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.schedule_automation() FROM PUBLIC;
CREATE TRIGGER schedule_automation AFTER INSERT ON public.outbox_events FOR EACH ROW
  WHEN (NEW.event_type IN ('issue.created','issue.updated','issue.transitioned','comment.created',
    'release.published','delivery.received','hook.received'))
  EXECUTE FUNCTION public.schedule_automation();
