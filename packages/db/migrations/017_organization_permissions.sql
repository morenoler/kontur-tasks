-- Cross-project authority is a separate, versioned list. A project editor
-- cannot grant itself organization-level privileges.
CREATE TABLE public.organization_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  author_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, author_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, version)
);
SELECT public.secure_tenant_table('public.organization_policies','SELECT, INSERT');

CREATE TABLE public.organization_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  policy_id uuid NOT NULL,
  position integer NOT NULL CHECK(position >= 0),
  action text NOT NULL CHECK (action IN ('bulk.use','project.create')),
  effect text NOT NULL CHECK (effect IN ('ALLOW','DENY')),
  user_id uuid,
  group_id uuid,
  CHECK (num_nonnulls(user_id, group_id) = 1),
  FOREIGN KEY (tenant_id, policy_id) REFERENCES public.organization_policies(tenant_id,id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.groups(tenant_id,id),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,policy_id,position),
  UNIQUE NULLS NOT DISTINCT (tenant_id,policy_id,action,effect,user_id,group_id)
);
SELECT public.secure_tenant_table('public.organization_grants','SELECT, INSERT');
