-- Programmes select existing goals and P3 scenarios. Store IDs, estimates and
-- proposed dates in baselines, never issue names or dependency descriptions.
CREATE TABLE public.portfolio_programs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  goal_id uuid NOT NULL,
  manager_id uuid NOT NULL,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 160),
  FOREIGN KEY(tenant_id,goal_id) REFERENCES public.goals(tenant_id,id),
  FOREIGN KEY(tenant_id,manager_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.portfolio_programs','SELECT, INSERT, UPDATE');
CREATE INDEX programs_by_goal ON public.portfolio_programs(tenant_id,goal_id,id);
CREATE INDEX programs_by_manager ON public.portfolio_programs(tenant_id,manager_id,id);

CREATE TABLE public.program_increments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  program_id uuid NOT NULL,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 160),
  scenario_id uuid NOT NULL,
  scenario_version bigint NOT NULL CHECK(scenario_version>0),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK(end_date>=start_date),
  epic_ids uuid[] NOT NULL CHECK(cardinality(epic_ids) BETWEEN 1 AND 500 AND array_position(epic_ids,NULL) IS NULL),
  baseline_no integer NOT NULL DEFAULT 1 CHECK(baseline_no>0),
  FOREIGN KEY(tenant_id,program_id) REFERENCES public.portfolio_programs(tenant_id,id),
  FOREIGN KEY(tenant_id,scenario_id) REFERENCES public.plan_scenarios(tenant_id,id)
);
SELECT public.secure_tenant_table('public.program_increments','SELECT, INSERT, UPDATE');
CREATE INDEX increments_by_program ON public.program_increments(tenant_id,program_id,start_date,id);
CREATE INDEX increments_by_scenario ON public.program_increments(tenant_id,scenario_id,id);

CREATE TABLE public.increment_baselines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  increment_id uuid NOT NULL,
  baseline_no integer NOT NULL CHECK(baseline_no>0),
  scenario_id uuid NOT NULL,
  scenario_version bigint NOT NULL CHECK(scenario_version>0),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK(end_date>=start_date),
  author_id uuid NOT NULL,
  items jsonb NOT NULL CHECK(jsonb_typeof(items)='array'),
  UNIQUE(tenant_id,increment_id,baseline_no),
  FOREIGN KEY(tenant_id,increment_id) REFERENCES public.program_increments(tenant_id,id),
  FOREIGN KEY(tenant_id,scenario_id) REFERENCES public.plan_scenarios(tenant_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.increment_baselines','SELECT, INSERT');
ALTER TABLE public.program_increments ADD CONSTRAINT increment_has_baseline
  FOREIGN KEY(tenant_id,id,baseline_no) REFERENCES public.increment_baselines(tenant_id,increment_id,baseline_no)
  DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE public.team_commitments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  increment_id uuid NOT NULL,
  team_id uuid NOT NULL,
  scenario_version bigint NOT NULL CHECK(scenario_version>0),
  baseline_no integer NOT NULL,
  state text NOT NULL CHECK(state IN ('PENDING','CONFIRMED','DECLINED','WITHDRAWN')),
  items jsonb NOT NULL CHECK(jsonb_typeof(items)='array'),
  decided_by uuid,
  decided_at timestamptz,
  note text CHECK(char_length(note) BETWEEN 1 AND 2000),
  CHECK((state IN ('CONFIRMED','DECLINED'))=(decided_by IS NOT NULL)),
  CHECK((decided_by IS NULL)=(decided_at IS NULL)),
  CHECK(decided_by IS NOT NULL OR note IS NULL),
  CHECK((state='WITHDRAWN')=(jsonb_array_length(items)=0)),
  UNIQUE(tenant_id,increment_id,team_id),
  FOREIGN KEY(tenant_id,increment_id,baseline_no) REFERENCES public.increment_baselines(tenant_id,increment_id,baseline_no),
  FOREIGN KEY(tenant_id,team_id) REFERENCES public.teams(tenant_id,id),
  FOREIGN KEY(tenant_id,decided_by) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.team_commitments','SELECT, INSERT, UPDATE');
CREATE INDEX commitments_by_team ON public.team_commitments(tenant_id,team_id,state,increment_id);

CREATE TABLE public.commitment_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  increment_id uuid NOT NULL,
  baseline_no integer NOT NULL,
  team_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('CONFIRMED','DECLINED')),
  author_id uuid NOT NULL,
  note text CHECK(char_length(note) BETWEEN 1 AND 2000),
  FOREIGN KEY(tenant_id,increment_id,baseline_no) REFERENCES public.increment_baselines(tenant_id,increment_id,baseline_no),
  FOREIGN KEY(tenant_id,increment_id,team_id) REFERENCES public.team_commitments(tenant_id,increment_id,team_id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.commitment_answers','SELECT, INSERT');
CREATE INDEX answers_by_increment ON public.commitment_answers(tenant_id,increment_id,baseline_no,created_at,id);
