-- Working copies live separately so that competing edits cannot overwrite
-- or reuse a revision number. Persist the exact graph once at publication.
ALTER TABLE public.scheme_versions ADD COLUMN graph jsonb CHECK (jsonb_typeof(graph)='object');
CREATE TABLE public.workflow_drafts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES public.tenants(id),
 version bigint NOT NULL DEFAULT 1 CHECK(version > 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 author_id uuid NOT NULL,
 base_id uuid NOT NULL,
 project_id uuid,
 graph jsonb NOT NULL CHECK (jsonb_typeof(graph)='object'),
 replacements jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(replacements)='array'),
 state text NOT NULL DEFAULT 'DRAFT' CHECK(state IN ('DRAFT','PUBLISHED','DISCARDED')),
 FOREIGN KEY(tenant_id,base_id) REFERENCES public.scheme_versions(tenant_id,id),
 FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id),
 FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
 UNIQUE (tenant_id,id)
);
CREATE INDEX drafts_by_author ON public.workflow_drafts (tenant_id,author_id,base_id,updated_at DESC) WHERE state='DRAFT';
CREATE INDEX revision_bindings ON public.scheme_bindings (tenant_id,scheme_version_id,project_id);
SELECT public.secure_tenant_table('public.workflow_drafts','SELECT, INSERT, UPDATE');
