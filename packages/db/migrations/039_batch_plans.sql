ALTER TABLE public.jobs DROP CONSTRAINT jobs_kind_check,
  ADD CONSTRAINT jobs_kind_check CHECK(kind IN ('WORKFLOW','EXPORT','BATCH'));

CREATE TABLE public.batch_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id uuid NOT NULL,
  access_revision bigint NOT NULL,
  operation text NOT NULL CHECK(operation IN ('EDIT','TRANSITION','ARCHIVE','DELETE','SECURITY','MOVE','IMPORT')),
  parameters jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(parameters)='object'),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes',
  state text NOT NULL DEFAULT 'PREVIEW' CHECK(state IN ('PREVIEW','EXECUTING','FINISHED','CANCELLED','EXPIRED')),
  job_id uuid,
  UNIQUE (tenant_id,id), UNIQUE(tenant_id,job_id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,job_id) REFERENCES public.jobs(tenant_id,id)
);
CREATE INDEX batch_expiration ON public.batch_plans(tenant_id,expires_at) WHERE state='PREVIEW';
SELECT public.secure_tenant_table('public.batch_plans','SELECT, INSERT, UPDATE');

CREATE TABLE public.batch_rows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  plan_id uuid NOT NULL,
  row_number integer NOT NULL CHECK(row_number BETWEEN 1 AND 1000),
  group_id uuid NOT NULL,
  root boolean NOT NULL DEFAULT true,
  issue_id uuid,
  expected_version bigint CHECK(expected_version>0),
  workflow_version_id uuid,
  scheme_version_id uuid,
  project_id uuid,
  command jsonb,
  preview jsonb,
  state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','SUCCEEDED','FAILED','SKIPPED')),
  error_code text,
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,plan_id,row_number),
  UNIQUE(tenant_id,plan_id,issue_id),
  FOREIGN KEY(tenant_id,plan_id) REFERENCES public.batch_plans(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
CREATE INDEX batch_pending ON public.batch_rows(tenant_id,plan_id,row_number) WHERE state='PENDING' AND root;
CREATE INDEX batch_groups ON public.batch_rows(tenant_id,plan_id,group_id);
CREATE INDEX batch_subject ON public.batch_rows(tenant_id,issue_id);
SELECT public.secure_tenant_table('public.batch_rows','SELECT, INSERT, UPDATE');

-- A suspended or abandoned plan is never another source of deleted content.
CREATE FUNCTION public.erase_batch_payload() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  UPDATE public.batch_rows r SET command=NULL,preview=NULL,
    state=CASE WHEN r.state='PENDING' THEN 'SKIPPED' ELSE r.state END,
    error_code=CASE WHEN r.state='PENDING' THEN 'NOT_FOUND' ELSE r.error_code END
    FROM public.batch_rows x WHERE x.tenant_id=NEW.tenant_id AND x.issue_id=NEW.id
    AND r.tenant_id=x.tenant_id AND r.plan_id=x.plan_id AND r.group_id=x.group_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.erase_batch_payload() FROM PUBLIC;
CREATE TRIGGER erase_batch_payload AFTER INSERT ON public.issue_purges
FOR EACH ROW EXECUTE FUNCTION public.erase_batch_payload();
