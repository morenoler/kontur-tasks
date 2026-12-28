-- Только стандартный профиль получает новые возможности автоматически.
UPDATE public.tenant_features SET
  modules=modules || ARRAY(SELECT m FROM unnest(ARRAY['DISCOVERY','PORTFOLIO']) m WHERE NOT m=ANY(modules)),
  version=version+1, updated_at=clock_timestamp()
  WHERE profile='SCALE' AND NOT (modules @> ARRAY['DISCOVERY','PORTFOLIO']);

ALTER TABLE public.projects DROP CONSTRAINT projects_kind_check,
  ADD CONSTRAINT projects_kind_check CHECK(kind IN ('SOFTWARE','BUSINESS','SERVICE','DISCOVERY')),
  ADD CONSTRAINT projects_discovery_template CHECK((kind='DISCOVERY')=(template='DISCOVERY'));

CREATE TABLE public.discovery_settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  fields jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(fields)='array'),
  UNIQUE(tenant_id,project_id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.discovery_settings','SELECT, INSERT, UPDATE');

CREATE TABLE public.idea_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  UNIQUE(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.idea_types','SELECT, INSERT, UPDATE');
CREATE UNIQUE INDEX idea_type_name ON public.idea_types
  (tenant_id,project_id,lower(name COLLATE pg_catalog."pg_c_utf8")) WHERE active;

CREATE TABLE public.discovery_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  user_id uuid NOT NULL,
  role text NOT NULL CHECK(role IN ('CREATOR','CONTRIBUTOR')),
  allow_create boolean NOT NULL DEFAULT false CHECK(role='CONTRIBUTOR' OR NOT allow_create),
  UNIQUE(tenant_id,project_id,user_id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.discovery_grants','SELECT, INSERT, DELETE');

CREATE TABLE public.ideas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  type_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  created_by uuid NOT NULL,
  title text NOT NULL CHECK(char_length(btrim(title)) BETWEEN 1 AND 255),
  problem text NOT NULL CHECK(btrim(problem)<>''),
  hypothesis text NOT NULL CHECK(btrim(hypothesis)<>''),
  expected_effect text NOT NULL CHECK(btrim(expected_effect)<>''),
  metric text NOT NULL CHECK(btrim(metric)<>''),
  target numeric(20,6) NOT NULL,
  actual numeric(20,6),
  measured_at timestamptz,
  stage text NOT NULL DEFAULT 'NEW' CHECK(stage IN ('NEW','EVALUATING','SELECTED','DELIVERING','MEASURED','REJECTED')),
  rejection_reason text,
  reach integer CHECK(reach>=0),
  impact numeric(3,2) CHECK(impact IN (0.25,0.5,1,2,3)),
  confidence_pct numeric(7,4) CHECK(confidence_pct BETWEEN 0 AND 100),
  effort numeric(14,6) CHECK(effort>0),
  -- Сохраняем точность для сортировки даже у двух одинаково округлённых оценок.
  rice numeric GENERATED ALWAYS AS
    ((reach * impact * confidence_pct)::numeric(70,44) / (100 * nullif(effort,0))) STORED,
  rank_value integer NOT NULL CHECK(rank_value>=0),
  start_date date,
  end_date date,
  mode text NOT NULL DEFAULT 'COUNT' CHECK(mode IN ('COUNT','POINTS')),
  level smallint NOT NULL DEFAULT 0 CHECK(level BETWEEN -1 AND 10),
  fields jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(fields)='object'),
  CHECK(start_date IS NULL OR end_date IS NULL OR start_date<=end_date),
  CHECK((stage='MEASURED')=(actual IS NOT NULL) AND (actual IS NULL)=(measured_at IS NULL)),
  CHECK((stage='REJECTED')=(rejection_reason IS NOT NULL) AND btrim(rejection_reason)<>''),
  UNIQUE(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id,type_id) REFERENCES public.idea_types(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,created_by) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.ideas','SELECT, INSERT, UPDATE');
CREATE INDEX idea_rice ON public.ideas(tenant_id,project_id,rice DESC NULLS LAST,id);
CREATE INDEX idea_rank ON public.ideas(tenant_id,project_id,rank_value,id);
CREATE INDEX idea_dates ON public.ideas(tenant_id,project_id,start_date,id);

CREATE TABLE public.idea_votes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  idea_id uuid NOT NULL,
  user_id uuid NOT NULL,
  UNIQUE(tenant_id,idea_id,user_id),
  FOREIGN KEY(tenant_id,idea_id) REFERENCES public.ideas(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.idea_votes','SELECT, INSERT, DELETE');

CREATE TABLE public.idea_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  problem_id uuid NOT NULL,
  solution_id uuid NOT NULL,
  CHECK(problem_id<>solution_id),
  UNIQUE(tenant_id,problem_id,solution_id),
  FOREIGN KEY(tenant_id,project_id,problem_id) REFERENCES public.ideas(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,solution_id) REFERENCES public.ideas(tenant_id,project_id,id)
);
SELECT public.secure_tenant_table('public.idea_links','SELECT, INSERT, DELETE');
CREATE INDEX idea_link_back ON public.idea_links(tenant_id,solution_id,problem_id);

CREATE TABLE public.idea_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  idea_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  UNIQUE(tenant_id,idea_id,issue_id),
  FOREIGN KEY(tenant_id,idea_id) REFERENCES public.ideas(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id)
);
SELECT public.secure_tenant_table('public.idea_deliveries','SELECT, INSERT, DELETE');
CREATE INDEX idea_delivery_back ON public.idea_deliveries(tenant_id,issue_id,idea_id);

CREATE TABLE public.idea_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  idea_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  action text NOT NULL,
  stage text NOT NULL,
  body text,
  FOREIGN KEY(tenant_id,idea_id) REFERENCES public.ideas(tenant_id,id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.idea_events','SELECT, INSERT');
CREATE INDEX idea_stream ON public.idea_events(tenant_id,idea_id,created_at DESC,id);

CREATE TABLE public.idea_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 120),
  layout text NOT NULL CHECK(layout IN ('LIST','MATRIX','STAGES','TIMELINE')),
  ordering text NOT NULL CHECK(ordering IN ('RICE','MANUAL','DATE')),
  stage text,
  removed_at timestamptz,
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.idea_views','SELECT, INSERT, UPDATE');
