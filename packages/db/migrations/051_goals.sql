ALTER TABLE public.organization_grants DROP CONSTRAINT organization_grants_action_check,
  ADD CONSTRAINT organization_grants_action_check CHECK(action IN ('project.create','bulk.use','goal.manage'));

-- Команда описывает совместную работу и загрузку. Она не участвует
-- в расчёте project_access и не создаёт назначения групп доступа.
CREATE TABLE public.teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  owner_id uuid NOT NULL,
  board_id uuid,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK(char_length(description)<=4000),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,board_id) REFERENCES public.boards(tenant_id,id)
);
CREATE UNIQUE INDEX team_names ON public.teams(tenant_id,lower(name));
CREATE INDEX team_board ON public.teams(tenant_id,board_id);
SELECT public.secure_tenant_table('public.teams','SELECT, INSERT, UPDATE');
CREATE TABLE public.team_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,team_id,user_id),
  FOREIGN KEY(tenant_id,team_id) REFERENCES public.teams(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX teams_by_user ON public.team_members(tenant_id,user_id,team_id);
SELECT public.secure_tenant_table('public.team_members','SELECT, INSERT, DELETE');
ALTER TABLE public.teams ADD CONSTRAINT owner_is_member
  FOREIGN KEY(tenant_id,id,owner_id) REFERENCES public.team_members(tenant_id,team_id,user_id)
  DEFERRABLE INITIALLY DEFERRED;

-- Сохраняются собственные поля цели. Значения из эпика разрешаются
-- по текущему доступу читателя и не попадают в общие записи или аудит.
CREATE TABLE public.goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  owner_id uuid NOT NULL,
  team_id uuid,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 255),
  description text NOT NULL DEFAULT '' CHECK(char_length(description)<=4000),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK(end_date>=start_date),
  labels text[] NOT NULL DEFAULT '{}' CHECK(cardinality(labels)<=50),
  state text NOT NULL CHECK(state IN ('ON_TRACK','AT_RISK','OFF_TRACK','DONE')),
  unit text CHECK(char_length(btrim(unit)) BETWEEN 1 AND 40),
  baseline double precision,
  target double precision,
  current_value double precision,
  CHECK(num_nonnulls(unit,baseline,target,current_value) IN (0,4)),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,team_id) REFERENCES public.teams(tenant_id,id)
);
CREATE INDEX goals_by_team ON public.goals(tenant_id,team_id,id);
CREATE INDEX goals_by_owner ON public.goals(tenant_id,owner_id,id);
SELECT public.secure_tenant_table('public.goals','SELECT, INSERT, UPDATE');

CREATE TABLE public.goal_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  goal_id uuid NOT NULL,
  kind text NOT NULL CHECK(kind IN ('PROJECT','EPIC','ISSUE')),
  issue_id uuid,
  project_id uuid,
  is_primary boolean NOT NULL DEFAULT false,
  sync_name boolean NOT NULL DEFAULT false,
  sync_dates boolean NOT NULL DEFAULT false,
  sync_labels boolean NOT NULL DEFAULT false,
  CHECK(num_nonnulls(issue_id,project_id)=1 AND (kind='PROJECT')=(project_id IS NOT NULL)),
  CHECK(NOT is_primary OR kind='EPIC'),
  CHECK(is_primary OR NOT(sync_name OR sync_dates OR sync_labels)),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,goal_id,issue_id), UNIQUE(tenant_id,goal_id,project_id),
  FOREIGN KEY(tenant_id,goal_id) REFERENCES public.goals(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
CREATE UNIQUE INDEX primary_goal_epic ON public.goal_links(tenant_id,goal_id) WHERE is_primary;
CREATE INDEX goals_for_issue ON public.goal_links(tenant_id,issue_id) WHERE issue_id IS NOT NULL;
SELECT public.secure_tenant_table('public.goal_links','SELECT, INSERT, DELETE');

CREATE TABLE public.goal_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  goal_id uuid NOT NULL,
  goal_version bigint NOT NULL CHECK(goal_version>0),
  author_id uuid NOT NULL,
  body text NOT NULL CHECK(char_length(btrim(body)) BETWEEN 1 AND 8000),
  state text NOT NULL CHECK(state IN ('ON_TRACK','AT_RISK','OFF_TRACK','DONE')),
  current_value double precision,
  link_ids uuid[] NOT NULL CHECK(cardinality(link_ids)<=100),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,goal_id,goal_version),
  FOREIGN KEY(tenant_id,goal_id) REFERENCES public.goals(tenant_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX goal_history ON public.goal_updates(tenant_id,goal_id,goal_version DESC);
SELECT public.secure_tenant_table('public.goal_updates','SELECT, INSERT');

CREATE TABLE public.goal_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  goal_id uuid NOT NULL,
  user_id uuid NOT NULL,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,goal_id,user_id),
  FOREIGN KEY(tenant_id,goal_id) REFERENCES public.goals(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.goal_subscriptions','SELECT, INSERT, DELETE');

CREATE TABLE public.goal_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  update_id uuid NOT NULL,
  user_id uuid NOT NULL,
  read boolean NOT NULL DEFAULT false,
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,update_id,user_id),
  FOREIGN KEY(tenant_id,update_id) REFERENCES public.goal_updates(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX goal_inbox ON public.goal_notices(tenant_id,user_id,created_at DESC,id DESC);
SELECT public.secure_tenant_table('public.goal_notices','SELECT, INSERT, UPDATE');
