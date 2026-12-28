-- Сотрудник поддержки получает проектную роль только в проекте обслуживания.
ALTER TABLE public.projects DROP CONSTRAINT projects_kind_check,
  ADD CONSTRAINT projects_kind_check CHECK(kind IN ('SOFTWARE','BUSINESS','SERVICE')),
  ADD CONSTRAINT projects_service_template CHECK((kind='SERVICE')=(template='SERVICE'));

CREATE OR REPLACE VIEW public.project_access WITH (security_invoker = true) AS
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
      WHEN bool_or(r.role='agent') THEN 'agent'
      WHEN bool_or(r.role='member') THEN 'member'
      WHEN bool_or(r.role='guest') THEN 'guest' ELSE 'viewer' END AS role
  FROM roles r
  JOIN public.memberships m ON m.tenant_id=r.tenant_id AND m.user_id=r.user_id AND m.state='ACTIVE'
  JOIN public.users u ON u.id=m.user_id AND u.state='ACTIVE'
  JOIN public.tenants t ON t.id=m.tenant_id AND t.state='ACTIVE'
  WHERE (m.role='guest' AND r.role='guest' AND r.direct)
    OR (m.role IN ('owner','admin','member') AND (r.role IN ('project_admin','member','viewer')
      OR (r.role='agent' AND r.direct AND EXISTS (SELECT FROM public.projects sp
        WHERE sp.tenant_id=r.tenant_id AND sp.id=r.project_id AND sp.kind='SERVICE'))))
  GROUP BY r.tenant_id,r.project_id,r.user_id
)
SELECT a.*,CASE WHEN p.kind='SERVICE' AND a.role IN ('agent','project_admin')
  AND NOT ('comment.internal'=ANY(rule.allows)) THEN array_append(rule.allows,'comment.internal')
  ELSE rule.allows END AS allows,rule.denies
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


CREATE TABLE public.service_brands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  project_id uuid NOT NULL,
  slug text NOT NULL CHECK(slug ~ '^[a-z][a-z0-9-]{1,62}$'),
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 120),
  locale text NOT NULL CHECK(locale IN ('ru','en')),
  theme text NOT NULL CHECK(theme ~ '^#[0-9a-fA-F]{6}$'),
  channels text[] NOT NULL CHECK(channels <@ ARRAY['PORTAL','EMAIL','CHAT','WIDGET'] AND cardinality(channels)>0),
  team_ids uuid[] NOT NULL DEFAULT '{}',
  assistant text NOT NULL DEFAULT '' CHECK(char_length(assistant)<=2000),
  UNIQUE(tenant_id,slug),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.service_brands','SELECT, INSERT, UPDATE');

CREATE TABLE public.portals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  slug text NOT NULL,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 120),
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE(tenant_id,slug),
  UNIQUE(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id) REFERENCES public.service_brands(tenant_id,id)
);
SELECT public.secure_tenant_table('public.portals','SELECT, INSERT, UPDATE');

CREATE TABLE public.customer_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  user_id uuid NOT NULL,
  active boolean NOT NULL DEFAULT true,
  products text[] NOT NULL DEFAULT '{}',
  terms text NOT NULL DEFAULT '' CHECK(char_length(terms)<=4000),
  notes text NOT NULL DEFAULT '' CHECK(char_length(notes)<=16000),
  UNIQUE(tenant_id,brand_id,user_id),
  FOREIGN KEY(tenant_id,brand_id) REFERENCES public.service_brands(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX customers_by_user ON public.customer_profiles(tenant_id,user_id,brand_id) WHERE active;
SELECT public.secure_tenant_table('public.customer_profiles','SELECT, INSERT, UPDATE');

CREATE TABLE public.profile_field_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  user_id uuid NOT NULL,
  field text NOT NULL CHECK(field IN ('products','terms','notes','organizations','requests')),
  can_read boolean NOT NULL,
  can_write boolean NOT NULL,
  UNIQUE(tenant_id,brand_id,user_id,field),
  FOREIGN KEY(tenant_id,brand_id) REFERENCES public.service_brands(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.profile_field_grants','SELECT, INSERT, UPDATE, DELETE');

CREATE TABLE public.customer_orgs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  UNIQUE(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id) REFERENCES public.service_brands(tenant_id,id)
);
CREATE UNIQUE INDEX customer_org_names ON public.customer_orgs(tenant_id,brand_id,lower(name));
SELECT public.secure_tenant_table('public.customer_orgs','SELECT, INSERT, UPDATE');

CREATE TABLE public.customer_org_members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  org_id uuid NOT NULL,
  user_id uuid NOT NULL,
  UNIQUE(tenant_id,org_id,user_id),
  FOREIGN KEY(tenant_id,brand_id,org_id) REFERENCES public.customer_orgs(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,user_id) REFERENCES public.customer_profiles(tenant_id,brand_id,user_id)
);
CREATE INDEX customer_org_lookup ON public.customer_org_members(tenant_id,brand_id,user_id,org_id);
SELECT public.secure_tenant_table('public.customer_org_members','SELECT, INSERT, DELETE');

CREATE TABLE public.request_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  portal_id uuid NOT NULL,
  project_id uuid NOT NULL,
  type_id uuid NOT NULL,
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 120),
  form_id uuid NOT NULL,
  form_revision_id uuid NOT NULL,
  status_map jsonb NOT NULL CHECK(jsonb_typeof(status_map)='object'),
  enabled boolean NOT NULL DEFAULT true,
  UNIQUE(tenant_id,brand_id,portal_id,project_id,id),
  FOREIGN KEY(tenant_id,brand_id,portal_id) REFERENCES public.portals(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,type_id) REFERENCES public.issue_types(tenant_id,id),
  FOREIGN KEY(tenant_id,form_id,form_revision_id) REFERENCES public.form_revisions(tenant_id,form_id,id)
);
CREATE UNIQUE INDEX service_type_names ON public.request_types(tenant_id,portal_id,project_id,lower(name)) WHERE enabled;
SELECT public.secure_tenant_table('public.request_types','SELECT, INSERT, UPDATE');

CREATE TABLE public.brand_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  project_id uuid NOT NULL,
  service_name text,
  position integer NOT NULL CHECK(position>=0),
  UNIQUE(tenant_id,brand_id,position),
  FOREIGN KEY(tenant_id,brand_id) REFERENCES public.service_brands(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
CREATE UNIQUE INDEX service_default_route ON public.brand_routes(tenant_id,brand_id) WHERE service_name IS NULL;
SELECT public.secure_tenant_table('public.brand_routes','SELECT, INSERT, DELETE');

CREATE TABLE public.service_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  portal_id uuid NOT NULL,
  project_id uuid NOT NULL,
  request_type_id uuid NOT NULL,
  issue_id uuid NOT NULL UNIQUE,
  requester_id uuid NOT NULL,
  channel text NOT NULL CHECK(channel IN ('PORTAL','EMAIL','CHAT','WIDGET')),
  answers jsonb NOT NULL CHECK(jsonb_typeof(answers)='object'),
  form_revision_id uuid NOT NULL,
  public_summary text NOT NULL CHECK(char_length(btrim(public_summary)) BETWEEN 1 AND 255),
  service_title text NOT NULL CHECK(char_length(btrim(service_title)) BETWEEN 1 AND 120),
  public_status text NOT NULL CHECK(char_length(btrim(public_status)) BETWEEN 1 AND 120),
  closed boolean NOT NULL DEFAULT false,
  shared_org_id uuid,
  assignment_revision bigint NOT NULL DEFAULT 0 CHECK(assignment_revision>=0),
  UNIQUE(tenant_id,brand_id,id),
  UNIQUE(tenant_id,project_id,id),
  UNIQUE(tenant_id,id,issue_id),
  FOREIGN KEY(tenant_id,brand_id,portal_id,project_id,request_type_id)
    REFERENCES public.request_types(tenant_id,brand_id,portal_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,issue_id) REFERENCES public.issues(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,brand_id,requester_id) REFERENCES public.customer_profiles(tenant_id,brand_id,user_id),
  FOREIGN KEY(tenant_id,brand_id,shared_org_id) REFERENCES public.customer_orgs(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,form_revision_id) REFERENCES public.form_revisions(tenant_id,id)
);
CREATE INDEX requests_by_customer ON public.service_requests(tenant_id,portal_id,requester_id,updated_at DESC,id);
CREATE INDEX requests_by_org ON public.service_requests(tenant_id,shared_org_id,id) WHERE shared_org_id IS NOT NULL;
CREATE INDEX requests_by_project ON public.service_requests(tenant_id,project_id,created_at,id);
SELECT public.secure_tenant_table('public.service_requests','SELECT, INSERT, UPDATE');

CREATE TABLE public.request_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  request_id uuid NOT NULL,
  user_id uuid NOT NULL,
  UNIQUE(tenant_id,request_id,user_id),
  FOREIGN KEY(tenant_id,brand_id,request_id) REFERENCES public.service_requests(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,user_id) REFERENCES public.customer_profiles(tenant_id,brand_id,user_id)
);
CREATE INDEX participant_requests ON public.request_participants(tenant_id,brand_id,user_id,request_id);
SELECT public.secure_tenant_table('public.request_participants','SELECT, INSERT, DELETE');

CREATE TABLE public.request_forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  request_id uuid NOT NULL,
  form_revision_id uuid NOT NULL,
  visibility text NOT NULL CHECK(visibility IN ('SHARED','INTERNAL')),
  author_id uuid NOT NULL,
  answers jsonb CHECK(jsonb_typeof(answers)='object'),
  answered_by uuid,
  CHECK((answers IS NULL)=(answered_by IS NULL)),
  FOREIGN KEY(tenant_id,request_id) REFERENCES public.service_requests(tenant_id,id),
  FOREIGN KEY(tenant_id,form_revision_id) REFERENCES public.form_revisions(tenant_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,answered_by) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX request_extra_forms ON public.request_forms(tenant_id,request_id,created_at,id);
SELECT public.secure_tenant_table('public.request_forms','SELECT, INSERT, UPDATE');

CREATE TABLE public.request_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  request_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  kind text NOT NULL,
  comment_id uuid,
  FOREIGN KEY(tenant_id,request_id) REFERENCES public.service_requests(tenant_id,id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,comment_id) REFERENCES public.comments(tenant_id,id)
);
CREATE INDEX request_event_timeline ON public.request_events(tenant_id,request_id,created_at,id);
SELECT public.secure_tenant_table('public.request_events','SELECT, INSERT');

-- Invalidate cached authorizations when a customer leaves a brand, a group,
-- or a single shared request. A replay may never resurrect a withdrawn right.
CREATE FUNCTION public.portal_access_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE public.tenants SET access_revision=access_revision+1
 WHERE id=coalesce(NEW.tenant_id,OLD.tenant_id);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.portal_access_changed() FROM PUBLIC;
CREATE TRIGGER portal_toggle AFTER UPDATE OF enabled ON public.portals
 FOR EACH ROW WHEN(NEW.enabled<>OLD.enabled) EXECUTE FUNCTION public.portal_access_changed();
CREATE TRIGGER profile_toggle AFTER UPDATE OF active ON public.customer_profiles
 FOR EACH ROW WHEN(NEW.active<>OLD.active) EXECUTE FUNCTION public.portal_access_changed();
CREATE TRIGGER profile_permissions AFTER INSERT OR UPDATE OR DELETE ON public.profile_field_grants
 FOR EACH ROW EXECUTE FUNCTION public.portal_access_changed();
CREATE TRIGGER org_toggle AFTER UPDATE OF active ON public.customer_orgs
 FOR EACH ROW WHEN(NEW.active<>OLD.active) EXECUTE FUNCTION public.portal_access_changed();
CREATE TRIGGER organization_permissions AFTER INSERT OR DELETE ON public.customer_org_members
 FOR EACH ROW EXECUTE FUNCTION public.portal_access_changed();
CREATE TRIGGER participant_permissions AFTER INSERT OR DELETE ON public.request_participants
 FOR EACH ROW EXECUTE FUNCTION public.portal_access_changed();
CREATE TRIGGER share_permissions AFTER UPDATE OF shared_org_id ON public.service_requests
 FOR EACH ROW WHEN(NEW.shared_org_id IS DISTINCT FROM OLD.shared_org_id) EXECUTE FUNCTION public.portal_access_changed();

-- Track changes from the regular issue editor, automation and the service desk.
-- Unmapped workflow states keep their previous customer label.
CREATE FUNCTION public.portal_status_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 UPDATE public.service_requests r SET
   public_status=coalesce(t.status_map->>NEW.status_id::text,r.public_status),
   closed=s.category='DONE', version=r.version+1, updated_at=clock_timestamp()
 FROM public.request_types t,public.statuses s
 WHERE r.issue_id=NEW.id AND r.tenant_id=NEW.tenant_id
  AND t.id=r.request_type_id AND t.tenant_id=r.tenant_id
  AND s.id=NEW.status_id AND s.tenant_id=r.tenant_id AND
  (coalesce(t.status_map->>NEW.status_id::text,r.public_status)<>r.public_status OR
    r.closed<>(s.category='DONE'));
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.portal_status_changed() FROM PUBLIC;
CREATE TRIGGER request_status AFTER UPDATE OF status_id ON public.issues
 FOR EACH ROW WHEN(OLD.status_id<>NEW.status_id) EXECUTE FUNCTION public.portal_status_changed();

CREATE FUNCTION public.portal_comment_changed() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.visibility<>OLD.visibility THEN
  RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='COMMENT_AREA_FIXED';
 END IF;
 IF NEW.visibility='SHARED' AND (TG_OP='INSERT' OR
   (NEW.body,NEW.deleted_at) IS DISTINCT FROM (OLD.body,OLD.deleted_at)) THEN
  UPDATE public.service_requests SET version=version+1,updated_at=clock_timestamp()
    WHERE tenant_id=NEW.tenant_id AND issue_id=NEW.issue_id;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.portal_comment_changed() FROM PUBLIC;
CREATE TRIGGER request_comment AFTER INSERT OR UPDATE OF visibility,body,deleted_at ON public.comments
 FOR EACH ROW EXECUTE FUNCTION public.portal_comment_changed();
