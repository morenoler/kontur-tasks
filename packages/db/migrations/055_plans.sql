-- P3. A plan contains source definitions. A scenario references an immutable
-- snapshot shared by forks and stores only differences against those rows.
CREATE TABLE public.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  author_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK(start_date<=end_date),
  timezone text NOT NULL CHECK(length(timezone) BETWEEN 1 AND 80),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.plans','SELECT, INSERT, UPDATE');
CREATE TABLE public.plan_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  plan_id uuid NOT NULL,
  source_type text NOT NULL CHECK(source_type IN ('PROJECT','BOARD','FILTER')),
  source_id uuid NOT NULL,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,plan_id,source_type,source_id),
  FOREIGN KEY(tenant_id,plan_id) REFERENCES public.plans(tenant_id,id)
);
CREATE INDEX plan_source_lookup ON public.plan_sources(tenant_id,source_type,source_id);
SELECT public.secure_tenant_table('public.plan_sources','SELECT, INSERT');

-- A saved filter can resolve to multiple projects. Persist the authorization
-- boundary separately so that changing a filter never grants access to a plan.
CREATE TABLE public.plan_projects (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  plan_id uuid NOT NULL,
  project_id uuid NOT NULL,
  PRIMARY KEY(tenant_id,plan_id,project_id),
  FOREIGN KEY(tenant_id,plan_id) REFERENCES public.plans(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.plan_projects','SELECT, INSERT');

-- The portfolio level cannot be a W1 issue or have an ordinary parent.
-- Distinct endpoint types and a unique epic preclude cycles and two parents.
CREATE TABLE public.portfolio_initiatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
CREATE INDEX initiative_project ON public.portfolio_initiatives(tenant_id,project_id);
SELECT public.secure_tenant_table('public.portfolio_initiatives','SELECT, INSERT');
CREATE TABLE public.portfolio_parents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  issue_id uuid NOT NULL,
  parent_id uuid NOT NULL CHECK(parent_id<>issue_id),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,issue_id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY(tenant_id,parent_id) REFERENCES public.portfolio_initiatives(tenant_id,id)
);
CREATE INDEX portfolio_children ON public.portfolio_parents(tenant_id,parent_id);
SELECT public.secure_tenant_table('public.portfolio_parents','SELECT, INSERT, DELETE');
CREATE FUNCTION public.check_portfolio_epic() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  IF NOT EXISTS (
    SELECT FROM public.issues i JOIN public.issue_types t ON t.tenant_id=i.tenant_id AND t.id=i.type_id
    WHERE i.tenant_id=NEW.tenant_id AND i.id=NEW.issue_id AND t.level=1 AND i.parent_id IS NULL
  ) THEN RAISE EXCEPTION 'Portfolio child must be an epic' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.check_portfolio_epic() FROM PUBLIC;
CREATE TRIGGER portfolio_epic BEFORE INSERT OR UPDATE ON public.portfolio_parents
  FOR EACH ROW EXECUTE FUNCTION public.check_portfolio_epic();

CREATE TABLE public.plan_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  plan_id uuid NOT NULL,
  snapshot_at timestamptz NOT NULL,
  sources jsonb NOT NULL CHECK(jsonb_typeof(sources)='array'),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,plan_id,id),
  FOREIGN KEY(tenant_id,plan_id) REFERENCES public.plans(tenant_id,id)
);
SELECT public.secure_tenant_table('public.plan_snapshots','SELECT, INSERT');
CREATE TABLE public.plan_snapshot_items (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  snapshot_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  base_version bigint NOT NULL CHECK(base_version>0),
  start_date date,
  due_date date CHECK(start_date<=due_date),
  points numeric(12,2) CHECK(points>=0),
  seconds bigint CHECK(seconds>=0),
  team_id uuid,
  initiative_id uuid,
  dependencies jsonb NOT NULL CHECK(jsonb_typeof(dependencies)='object'),
  PRIMARY KEY(tenant_id,snapshot_id,issue_id),
  FOREIGN KEY(tenant_id,snapshot_id) REFERENCES public.plan_snapshots(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY(tenant_id,team_id) REFERENCES public.teams(tenant_id,id),
  FOREIGN KEY(tenant_id,initiative_id) REFERENCES public.portfolio_initiatives(tenant_id,id)
);
SELECT public.secure_tenant_table('public.plan_snapshot_items','SELECT, INSERT');
CREATE TABLE public.plan_scenarios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  plan_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  snapshot_at timestamptz NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  view_settings jsonb NOT NULL CHECK(jsonb_typeof(view_settings)='object'),
  skipped jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(skipped)='array'),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,id,snapshot_id),
  FOREIGN KEY(tenant_id,plan_id,snapshot_id) REFERENCES public.plan_snapshots(tenant_id,plan_id,id)
);
CREATE INDEX scenarios_by_plan ON public.plan_scenarios(tenant_id,plan_id,created_at,id);
SELECT public.secure_tenant_table('public.plan_scenarios','SELECT, INSERT, UPDATE');
CREATE TABLE public.plan_changes (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  scenario_id uuid NOT NULL,
  snapshot_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  base_version bigint NOT NULL CHECK(base_version>0),
  base_values jsonb NOT NULL CHECK(jsonb_typeof(base_values)='object'),
  changes jsonb NOT NULL CHECK(jsonb_typeof(changes)='object' AND changes<>'{}'::jsonb),
  automatic boolean NOT NULL DEFAULT false,
  PRIMARY KEY(tenant_id,scenario_id,issue_id),
  FOREIGN KEY(tenant_id,scenario_id,snapshot_id) REFERENCES public.plan_scenarios(tenant_id,id,snapshot_id),
  FOREIGN KEY(tenant_id,snapshot_id,issue_id) REFERENCES public.plan_snapshot_items(tenant_id,snapshot_id,issue_id)
);
SELECT public.secure_tenant_table('public.plan_changes','SELECT, INSERT, DELETE');

CREATE TABLE public.plan_capacities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  scenario_id uuid NOT NULL,
  team_id uuid NOT NULL,
  board_id uuid NOT NULL,
  sprint_id uuid,
  period_start date NOT NULL,
  period_end date NOT NULL CHECK(period_start<=period_end),
  unit text NOT NULL CHECK(unit IN ('POINTS','SECONDS')),
  capacity numeric(12,2) NOT NULL CHECK(capacity>=0 AND (unit='POINTS' OR capacity=trunc(capacity))),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,scenario_id,team_id,period_start),
  FOREIGN KEY(tenant_id,scenario_id) REFERENCES public.plan_scenarios(tenant_id,id),
  FOREIGN KEY(tenant_id,team_id) REFERENCES public.teams(tenant_id,id),
  FOREIGN KEY(tenant_id,board_id) REFERENCES public.boards(tenant_id,id),
  FOREIGN KEY(tenant_id,sprint_id) REFERENCES public.sprints(tenant_id,id)
);
SELECT public.secure_tenant_table('public.plan_capacities','SELECT, INSERT, DELETE');
-- Serialize on the scenario, without requiring the optional btree_gist extension.
CREATE FUNCTION public.check_plan_period() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  PERFORM FROM public.plan_scenarios WHERE tenant_id=NEW.tenant_id AND id=NEW.scenario_id FOR UPDATE;
  IF EXISTS(
    SELECT FROM public.plan_capacities c WHERE c.tenant_id=NEW.tenant_id AND c.scenario_id=NEW.scenario_id
      AND c.team_id=NEW.team_id AND c.id<>NEW.id AND c.period_start<=NEW.period_end AND c.period_end>=NEW.period_start
  ) THEN RAISE EXCEPTION 'Overlapping capacity periods' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.check_plan_period() FROM PUBLIC;
CREATE TRIGGER plan_period BEFORE INSERT OR UPDATE ON public.plan_capacities
  FOR EACH ROW EXECUTE FUNCTION public.check_plan_period();
CREATE TABLE public.plan_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  scenario_id uuid NOT NULL,
  user_id uuid NOT NULL,
  issue_id uuid,
  week_start date NOT NULL CHECK(extract(isodow FROM week_start)=1),
  kind text NOT NULL CHECK(kind IN ('WORK','OTHER','LEAVE')),
  seconds integer NOT NULL CHECK(seconds>=0),
  CHECK((kind<>'WORK' OR issue_id IS NOT NULL) AND (kind<>'LEAVE' OR issue_id IS NULL)),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,scenario_id) REFERENCES public.plan_scenarios(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id)
);
CREATE INDEX weekly_allocations ON public.plan_allocations(tenant_id,scenario_id,week_start,user_id);
SELECT public.secure_tenant_table('public.plan_allocations','SELECT, INSERT, DELETE');

-- M2 reserved the release tables as read-only for dependency checks.
ALTER TABLE public.plan_releases ADD CONSTRAINT release_scenario
  FOREIGN KEY(tenant_id,scenario_id) REFERENCES public.plan_scenarios(tenant_id,id);
CREATE INDEX plan_release_scenario ON public.plan_releases(tenant_id,scenario_id);
DO $grant$
DECLARE app_role name:=current_setting('kontur.migration_role');
BEGIN
  EXECUTE format('GRANT INSERT, UPDATE, DELETE ON public.plan_releases TO %I',app_role);
  EXECUTE format('GRANT INSERT, DELETE ON public.plan_release_members TO %I',app_role);
END $grant$;
