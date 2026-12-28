-- Снимок для проверки и публикации конфигурации внутри целевой организации.
-- Содержимое проходит через строгий формат без подключений и учётных данных.
CREATE TABLE public.sandbox_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '15 minutes',
  author_id uuid NOT NULL,
  project_id uuid NOT NULL,
  project_version bigint NOT NULL CHECK(project_version>0),
  policy_version bigint NOT NULL CHECK(policy_version>0),
  base_id uuid NOT NULL,
  input jsonb NOT NULL,
  valid boolean NOT NULL,
  published_at timestamptz,
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,base_id) REFERENCES public.scheme_versions(tenant_id,id),
  CHECK (jsonb_typeof(input)='object' AND input#>>'{package,format}' IS NOT DISTINCT FROM '1'
     AND input->>'project_id' IS NOT NULL AND (input->>'project_id')::uuid=project_id),
  CHECK ((published_at IS NULL AND version=1) OR
    (valid AND published_at IS NOT NULL AND published_at<expires_at AND version=2))
);
CREATE INDEX sandbox_expiry ON public.sandbox_transfers(tenant_id,expires_at);
SELECT public.secure_tenant_table('public.sandbox_transfers','SELECT, INSERT, UPDATE, DELETE');
