-- The default policy (version 1) needs no per-project storage. Later versions
-- are immutable snapshots. Publishing changes only the project's pointer.
CREATE TABLE public.permission_schemes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  author_id uuid NOT NULL,
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id, id),
  FOREIGN KEY (tenant_id, author_id) REFERENCES public.memberships(tenant_id, user_id),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, project_id, id),
  UNIQUE (tenant_id, project_id, version)
);
SELECT public.secure_tenant_table('public.permission_schemes', 'SELECT, INSERT');
ALTER TABLE public.projects ADD COLUMN permission_scheme_id uuid,
  ADD CONSTRAINT project_permission_scope FOREIGN KEY (tenant_id, id, permission_scheme_id)
    REFERENCES public.permission_schemes(tenant_id, project_id, id);

CREATE TABLE public.project_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  code text NOT NULL CHECK (code IN ('project_admin','member','viewer')),
  FOREIGN KEY (tenant_id, project_id) REFERENCES public.projects(tenant_id,id),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,project_id,code)
);
SELECT public.secure_tenant_table('public.project_roles', 'SELECT, INSERT');

CREATE TABLE public.role_bindings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  project_id uuid NOT NULL,
  permission_scheme_id uuid NOT NULL,
  role text NOT NULL,
  user_id uuid,
  group_id uuid,
  position integer NOT NULL CHECK(position >= 0),
  CHECK (num_nonnulls(user_id, group_id) = 1),
  FOREIGN KEY (tenant_id, project_id, permission_scheme_id)
    REFERENCES public.permission_schemes(tenant_id,project_id,id),
  FOREIGN KEY (tenant_id, project_id, role) REFERENCES public.project_roles(tenant_id,project_id,code),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.groups(tenant_id,id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,permission_scheme_id,position),
  UNIQUE NULLS NOT DISTINCT (tenant_id,permission_scheme_id,role,user_id,group_id)
);
CREATE INDEX roles_by_group ON public.role_bindings(tenant_id, group_id, permission_scheme_id)
  WHERE group_id IS NOT NULL;
CREATE INDEX roles_by_user ON public.role_bindings(tenant_id, user_id, permission_scheme_id)
  WHERE user_id IS NOT NULL;
SELECT public.secure_tenant_table('public.role_bindings', 'SELECT, INSERT');

CREATE TABLE public.grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  permission_scheme_id uuid NOT NULL,
  action text NOT NULL CHECK (action <> 'bulk.use' AND length(action) BETWEEN 1 AND 80),
  effect text NOT NULL CHECK (effect IN ('ALLOW', 'DENY')),
  role text CHECK (role IN ('project_admin','member','viewer','guest','agent')),
  user_id uuid,
  group_id uuid,
  position integer NOT NULL CHECK(position >= 0),
  CHECK (num_nonnulls(user_id, group_id, role) = 1),
  FOREIGN KEY (tenant_id, permission_scheme_id) REFERENCES public.permission_schemes(tenant_id, id),
  FOREIGN KEY (tenant_id, group_id) REFERENCES public.groups(tenant_id,id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,permission_scheme_id,position),
  UNIQUE NULLS NOT DISTINCT (tenant_id,permission_scheme_id,action,effect,role,user_id,group_id)
);
CREATE INDEX grants_by_group ON public.grants(tenant_id, group_id, permission_scheme_id)
  WHERE group_id IS NOT NULL;
SELECT public.secure_tenant_table('public.grants', 'SELECT, INSERT');

-- Run as the caller so all source tables enforce the transaction's tenant.
-- One effective row per person, even for overlapping roles and groups.
CREATE VIEW public.project_access WITH (security_invoker = true) AS
WITH roles AS (
  SELECT pm.tenant_id,pm.project_id,pm.user_id,pm.role,true AS direct
    FROM public.project_members pm WHERE pm.state='ACTIVE'
  UNION ALL
  SELECT b.tenant_id,b.project_id,coalesce(b.user_id,gm.user_id),b.role,false
    FROM public.role_bindings b
    JOIN public.projects p ON p.tenant_id=b.tenant_id AND p.id=b.project_id
      AND p.permission_scheme_id=b.permission_scheme_id
    LEFT JOIN public.groups g ON g.tenant_id=b.tenant_id AND g.id=b.group_id AND g.active
    LEFT JOIN public.group_members gm ON gm.tenant_id=g.tenant_id AND gm.group_id=g.id
    WHERE b.user_id IS NOT NULL OR gm.user_id IS NOT NULL
), principals AS (
  SELECT r.tenant_id,r.project_id,r.user_id,
    array_agg(DISTINCT r.role) AS roles,
    max(r.role) FILTER (WHERE r.direct) AS direct_role,
    bool_or(NOT r.direct) AS delegated,
    CASE WHEN bool_or(r.role='project_admin') THEN 'project_admin'
      WHEN bool_or(r.role='member') THEN 'member'
      WHEN bool_or(r.role='guest') THEN 'guest' ELSE 'viewer' END AS role
  FROM roles r
  JOIN public.memberships m ON m.tenant_id=r.tenant_id AND m.user_id=r.user_id AND m.state='ACTIVE'
  JOIN public.users u ON u.id=m.user_id AND u.state='ACTIVE'
  JOIN public.tenants t ON t.id=m.tenant_id AND t.state='ACTIVE'
  WHERE (m.role='guest' AND r.role='guest' AND r.direct)
    OR (m.role IN ('owner','admin','member') AND r.role IN ('project_admin','member','viewer'))
  GROUP BY r.tenant_id,r.project_id,r.user_id
)
SELECT a.*,rule.allows,rule.denies
FROM principals a
JOIN public.projects p ON p.tenant_id=a.tenant_id AND p.id=a.project_id
CROSS JOIN LATERAL (
  SELECT coalesce(array_agg(DISTINCT gr.action) FILTER (WHERE gr.effect='ALLOW'), '{}') AS allows,
    coalesce(array_agg(DISTINCT gr.action) FILTER (WHERE gr.effect='DENY'), '{}') AS denies
  FROM public.grants gr
  WHERE gr.tenant_id=a.tenant_id AND gr.permission_scheme_id=p.permission_scheme_id
    AND (gr.user_id=a.user_id OR gr.role=ANY(a.roles) OR EXISTS (
      SELECT FROM public.group_members gm JOIN public.groups g
        ON g.tenant_id=gm.tenant_id AND g.id=gm.group_id AND g.active
      WHERE gm.tenant_id=a.tenant_id AND gm.group_id=gr.group_id AND gm.user_id=a.user_id
    ))
) rule
WHERE NOT ('project.view'=ANY(rule.denies));

DO $$ BEGIN
  EXECUTE format('GRANT SELECT ON public.project_access TO %I',current_setting('kontur.migration_role'));
END $$;
