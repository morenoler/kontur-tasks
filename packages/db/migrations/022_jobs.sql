-- A committed checkpoint is also the next claim. PostgreSQL rolls back
-- a disconnected worker's uncommitted changes and releases its row lock.
CREATE TABLE public.jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 version bigint NOT NULL DEFAULT 1 CHECK(version>0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 author_id uuid NOT NULL,
 access_revision bigint NOT NULL,
 correlation_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('WORKFLOW','EXPORT')),
 state text NOT NULL DEFAULT 'QUEUED' CHECK(state IN ('QUEUED','RUNNING','SUCCEEDED','PARTIAL','FAILED','CANCELLED')),
 phase text NOT NULL DEFAULT 'PREPARE' CHECK(phase IN ('PREPARE','SWITCH','FINISHED')),
 progress integer NOT NULL DEFAULT 0 CHECK(progress BETWEEN 0 AND 100),
 error_count integer NOT NULL DEFAULT 0 CHECK(error_count >= 0),
 error_code text,
 parameters jsonb NOT NULL CHECK(jsonb_typeof(parameters)='object'),
 cursor_id uuid,
 draft_id uuid,
 result_expires_at timestamptz,
 FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,draft_id) REFERENCES public.workflow_drafts(tenant_id,id),
 CHECK((kind='WORKFLOW')=(draft_id IS NOT NULL)),
 UNIQUE(tenant_id,id)
);
CREATE INDEX jobs_ready ON public.jobs(tenant_id,updated_at,id) WHERE state IN ('QUEUED','RUNNING');
CREATE UNIQUE INDEX draft_busy ON public.jobs(tenant_id,draft_id) WHERE state IN ('QUEUED','RUNNING');
CREATE INDEX jobs_by_owner ON public.jobs(tenant_id,author_id,created_at DESC,id DESC);
SELECT public.secure_tenant_table('public.jobs','SELECT, INSERT, UPDATE');

CREATE TABLE public.job_projects (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 job_id uuid NOT NULL,
 project_id uuid NOT NULL,
 FOREIGN KEY(tenant_id,job_id) REFERENCES public.jobs(tenant_id,id),
 FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
 UNIQUE(tenant_id,job_id,project_id),
 UNIQUE(tenant_id,id)
);
CREATE INDEX job_scope ON public.job_projects (tenant_id,project_id,job_id);
SELECT public.secure_tenant_table('public.job_projects','SELECT, INSERT, DELETE');

CREATE TABLE public.workflow_migration_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 job_id uuid NOT NULL,
 issue_id uuid NOT NULL,
 from_status_id uuid NOT NULL,
 to_status_id uuid NOT NULL,
 resolution_id uuid,
 FOREIGN KEY(tenant_id,job_id) REFERENCES public.jobs(tenant_id,id),
 FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
 FOREIGN KEY(tenant_id,from_status_id) REFERENCES public.statuses(tenant_id,id),
 FOREIGN KEY(tenant_id,to_status_id) REFERENCES public.statuses(tenant_id,id),
 FOREIGN KEY(tenant_id,resolution_id) REFERENCES public.resolutions(tenant_id,id),
 UNIQUE(tenant_id,job_id,issue_id),
 UNIQUE(tenant_id,id)
);
SELECT public.secure_tenant_table('public.workflow_migration_items','SELECT, INSERT, DELETE');
