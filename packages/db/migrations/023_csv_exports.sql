-- Store a short-lived ordered manifest. Values are projected under the
-- recipient's current permissions on download, never copied into job logs.
CREATE TABLE public.export_items (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 job_id uuid NOT NULL,
 position bigint NOT NULL CHECK(position>0),
 issue_id uuid NOT NULL,
 expected_version bigint NOT NULL CHECK(expected_version>0),
 FOREIGN KEY(tenant_id,job_id) REFERENCES public.jobs(tenant_id,id),
 FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
 UNIQUE(tenant_id,job_id,issue_id),
 UNIQUE(tenant_id,job_id,position),
 UNIQUE(tenant_id,id)
);
CREATE INDEX jobs_expiring ON public.jobs(tenant_id,result_expires_at,id) WHERE result_expires_at IS NOT NULL;
SELECT public.secure_tenant_table('public.export_items','SELECT, INSERT, DELETE');
