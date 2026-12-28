CREATE TABLE public.incident_details (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  service_id uuid NOT NULL,
  issue_id uuid NOT NULL UNIQUE,
  severity text NOT NULL CHECK(severity IN ('SEV1','SEV2','SEV3','SEV4')),
  started_at timestamptz NOT NULL,
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  recovered_at timestamptz,
  closed_at timestamptz,
  timeline text,
  lessons text,
  no_actions_reason text,
  UNIQUE(tenant_id,project_id,id),
  UNIQUE(tenant_id,service_id,id),
  CHECK((acknowledged_at IS NULL) = (acknowledged_by IS NULL)),
  CHECK(recovered_at IS NULL OR acknowledged_at IS NOT NULL AND recovered_at>=acknowledged_at),
  CHECK(closed_at IS NULL OR recovered_at IS NOT NULL AND closed_at>=recovered_at),
  FOREIGN KEY(tenant_id,project_id,service_id) REFERENCES public.services(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,issue_id) REFERENCES public.issues(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,acknowledged_by) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX incidents_by_service ON public.incident_details(tenant_id,service_id,created_at DESC,id);
CREATE INDEX incidents_by_project ON public.incident_details(tenant_id,project_id,created_at DESC,id);
SELECT public.secure_tenant_table('public.incident_details','SELECT, INSERT, UPDATE');

CREATE TABLE public.alert_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  service_id uuid NOT NULL,
  author_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 100),
  sealed_key text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  UNIQUE(tenant_id,service_id,id),
  FOREIGN KEY(tenant_id,service_id) REFERENCES public.services(tenant_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.alert_connections','SELECT, INSERT, UPDATE');

CREATE TABLE public.alert_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  service_id uuid NOT NULL,
  fingerprint text NOT NULL CHECK(length(btrim(fingerprint)) BETWEEN 1 AND 200),
  summary text NOT NULL CHECK(length(btrim(summary)) BETWEEN 1 AND 255),
  severity text NOT NULL CHECK(severity IN ('SEV1','SEV2','SEV3','SEV4')),
  first_at timestamptz NOT NULL,
  last_at timestamptz NOT NULL CHECK(last_at>=first_at),
  recovered_at timestamptz,
  incident_id uuid,
  event_count integer NOT NULL DEFAULT 1 CHECK(event_count>0),
  UNIQUE(tenant_id,service_id,id),
  FOREIGN KEY(tenant_id,service_id) REFERENCES public.services(tenant_id,id),
  FOREIGN KEY(tenant_id,service_id,incident_id) REFERENCES public.incident_details(tenant_id,service_id,id)
);
CREATE UNIQUE INDEX one_active_alert_group ON public.alert_groups(tenant_id,service_id,fingerprint) WHERE recovered_at IS NULL;
CREATE INDEX alerts_by_service ON public.alert_groups(tenant_id,service_id,last_at DESC,id);
CREATE INDEX alerts_by_incident ON public.alert_groups(tenant_id,incident_id);
SELECT public.secure_tenant_table('public.alert_groups','SELECT, INSERT, UPDATE');

CREATE TABLE public.service_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  service_id uuid NOT NULL,
  connection_id uuid NOT NULL,
  external_event_id text NOT NULL CHECK(length(btrim(external_event_id)) BETWEEN 1 AND 200),
  group_id uuid NOT NULL,
  incident_id uuid,
  kind text NOT NULL CHECK(kind IN ('FAILURE','RECOVERY')),
  summary text NOT NULL CHECK(length(btrim(summary)) BETWEEN 1 AND 255),
  severity text NOT NULL CHECK(severity IN ('SEV1','SEV2','SEV3','SEV4')),
  occurred_at timestamptz NOT NULL,
  UNIQUE(tenant_id,connection_id,external_event_id),
  FOREIGN KEY(tenant_id,service_id,connection_id) REFERENCES public.alert_connections(tenant_id,service_id,id),
  FOREIGN KEY(tenant_id,service_id,group_id) REFERENCES public.alert_groups(tenant_id,service_id,id),
  FOREIGN KEY(tenant_id,service_id,incident_id) REFERENCES public.incident_details(tenant_id,service_id,id)
);
CREATE INDEX signals_by_group ON public.service_alerts(tenant_id,group_id,occurred_at,id);
SELECT public.secure_tenant_table('public.service_alerts','SELECT, INSERT');

CREATE TABLE public.incident_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  incident_id uuid NOT NULL,
  request_id uuid NOT NULL,
  author_id uuid NOT NULL,
  UNIQUE(tenant_id,incident_id,request_id),
  FOREIGN KEY(tenant_id,project_id,incident_id) REFERENCES public.incident_details(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,request_id) REFERENCES public.service_requests(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.incident_requests','SELECT, INSERT');

CREATE TABLE public.incident_updates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  incident_id uuid NOT NULL,
  author_id uuid NOT NULL,
  impact text NOT NULL CHECK(length(btrim(impact)) BETWEEN 1 AND 2000),
  next_update_at timestamptz NOT NULL,
  FOREIGN KEY(tenant_id,incident_id) REFERENCES public.incident_details(tenant_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX incident_history ON public.incident_updates(tenant_id,incident_id,created_at,id);
SELECT public.secure_tenant_table('public.incident_updates','SELECT, INSERT');

CREATE TABLE public.incident_publications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  update_id uuid NOT NULL,
  request_id uuid NOT NULL,
  comment_id uuid NOT NULL,
  UNIQUE(tenant_id,update_id,request_id),
  FOREIGN KEY(tenant_id,update_id) REFERENCES public.incident_updates(tenant_id,id),
  FOREIGN KEY(tenant_id,request_id) REFERENCES public.service_requests(tenant_id,id),
  FOREIGN KEY(tenant_id,comment_id) REFERENCES public.comments(tenant_id,id)
);
SELECT public.secure_tenant_table('public.incident_publications','SELECT, INSERT');

CREATE TABLE public.incident_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  incident_id uuid NOT NULL,
  issue_id uuid NOT NULL UNIQUE,
  author_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 255),
  due_date date NOT NULL,
  FOREIGN KEY(tenant_id,project_id,incident_id) REFERENCES public.incident_details(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,issue_id) REFERENCES public.issues(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE UNIQUE INDEX no_duplicate_actions ON public.incident_actions(tenant_id,incident_id,lower(title COLLATE pg_catalog."pg_c_utf8"),owner_id,due_date);
SELECT public.secure_tenant_table('public.incident_actions','SELECT, INSERT');

CREATE TABLE public.problem_details (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  service_id uuid NOT NULL,
  project_id uuid NOT NULL,
  issue_id uuid NOT NULL UNIQUE,
  root_cause text NOT NULL,
  workaround text NOT NULL,
  closed_at timestamptz,
  UNIQUE(tenant_id,service_id,id),
  FOREIGN KEY(tenant_id,project_id,issue_id) REFERENCES public.issues(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,service_id) REFERENCES public.services(tenant_id,project_id,id)
);
SELECT public.secure_tenant_table('public.problem_details','SELECT, INSERT, UPDATE');

CREATE TABLE public.problem_incidents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  service_id uuid NOT NULL,
  incident_id uuid NOT NULL,
  problem_id uuid NOT NULL,
  UNIQUE(tenant_id,problem_id,incident_id),
  FOREIGN KEY(tenant_id,service_id,incident_id) REFERENCES public.incident_details(tenant_id,service_id,id),
  FOREIGN KEY(tenant_id,service_id,problem_id) REFERENCES public.problem_details(tenant_id,service_id,id)
);
CREATE INDEX related_problems ON public.problem_incidents(tenant_id,incident_id,problem_id);
SELECT public.secure_tenant_table('public.problem_incidents','SELECT, INSERT, DELETE');
