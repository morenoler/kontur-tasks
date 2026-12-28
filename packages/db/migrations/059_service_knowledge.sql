-- Editing a draft does not publish private changes. The previous published
-- revision remains independently readable until publication or withdrawal.
CREATE TABLE public.knowledge_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  portal_id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 255),
  body text NOT NULL CHECK(length(btrim(body)) BETWEEN 1 AND 50000),
  language text NOT NULL CHECK(language IN ('ru','en')),
  audience text NOT NULL CHECK(audience IN ('BRAND','ORGANIZATIONS')),
  organization_ids uuid[] NOT NULL DEFAULT '{}',
  CHECK((audience='BRAND' AND cardinality(organization_ids)=0)
     OR (audience='ORGANIZATIONS' AND cardinality(organization_ids) BETWEEN 1 AND 100)),
  state text NOT NULL CHECK(state IN ('DRAFT','PUBLISHED','ARCHIVED')),
  published_revision_id uuid,
  CHECK(state<>'ARCHIVED' OR published_revision_id IS NULL),
  UNIQUE(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,portal_id) REFERENCES public.portals(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
CREATE INDEX articles_by_project ON public.knowledge_articles(tenant_id,project_id,id);
CREATE INDEX published_articles ON public.knowledge_articles(tenant_id,portal_id,published_revision_id)
  WHERE published_revision_id IS NOT NULL;
SELECT public.secure_tenant_table('public.knowledge_articles','SELECT, INSERT, UPDATE');
CREATE TABLE public.article_revisions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  article_id uuid NOT NULL,
  article_version bigint NOT NULL CHECK(article_version>0),
  title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 255),
  body text NOT NULL CHECK(length(btrim(body)) BETWEEN 1 AND 50000),
  language text NOT NULL CHECK(language IN ('ru','en')),
  audience text NOT NULL CHECK(audience IN ('BRAND','ORGANIZATIONS')),
  organization_ids uuid[] NOT NULL DEFAULT '{}',
  CHECK((audience='BRAND' AND cardinality(organization_ids)=0)
     OR (audience='ORGANIZATIONS' AND cardinality(organization_ids) BETWEEN 1 AND 100)),
  UNIQUE(tenant_id,brand_id,id),
  UNIQUE(tenant_id,article_id,article_version),
  UNIQUE(tenant_id,article_id,id),
  FOREIGN KEY(tenant_id,brand_id,article_id) REFERENCES public.knowledge_articles(tenant_id,brand_id,id)
);
ALTER TABLE public.knowledge_articles ADD CONSTRAINT article_publication
  FOREIGN KEY(tenant_id,id,published_revision_id) REFERENCES public.article_revisions(tenant_id,article_id,id);
SELECT public.secure_tenant_table('public.article_revisions','SELECT, INSERT');

CREATE TABLE public.article_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  request_id uuid NOT NULL,
  article_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  comment_id uuid NOT NULL,
  UNIQUE(tenant_id,comment_id),
  FOREIGN KEY(tenant_id,brand_id,article_id) REFERENCES public.knowledge_articles(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,request_id) REFERENCES public.service_requests(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,request_id,issue_id) REFERENCES public.service_requests(tenant_id,id,issue_id),
  FOREIGN KEY(tenant_id,issue_id,comment_id) REFERENCES public.comments(tenant_id,issue_id,id)
);
CREATE INDEX shared_knowledge ON public.article_shares(tenant_id,request_id,article_id);
SELECT public.secure_tenant_table('public.article_shares','SELECT, INSERT');

CREATE TABLE public.article_opens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  revision_id uuid NOT NULL,
  user_id uuid NOT NULL,
  request_id uuid,
  FOREIGN KEY(tenant_id,brand_id,revision_id) REFERENCES public.article_revisions(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,user_id) REFERENCES public.customer_profiles(tenant_id,brand_id,user_id),
  FOREIGN KEY(tenant_id,brand_id,request_id) REFERENCES public.service_requests(tenant_id,brand_id,id)
);
CREATE INDEX article_opens_by_date ON public.article_opens(tenant_id,brand_id,created_at);
SELECT public.secure_tenant_table('public.article_opens','SELECT, INSERT');
CREATE TABLE public.article_ratings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  revision_id uuid NOT NULL,
  user_id uuid NOT NULL,
  request_id uuid,
  helpful boolean NOT NULL,
  UNIQUE(tenant_id,revision_id,user_id),
  FOREIGN KEY(tenant_id,brand_id,revision_id) REFERENCES public.article_revisions(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,user_id) REFERENCES public.customer_profiles(tenant_id,brand_id,user_id),
  FOREIGN KEY(tenant_id,brand_id,request_id) REFERENCES public.service_requests(tenant_id,brand_id,id)
);
CREATE INDEX article_ratings_by_date ON public.article_ratings(tenant_id,brand_id,created_at);
SELECT public.secure_tenant_table('public.article_ratings','SELECT, INSERT');

CREATE UNIQUE INDEX rated_request_owner ON public.service_requests(tenant_id,brand_id,id,requester_id);
CREATE TABLE public.request_ratings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  brand_id uuid NOT NULL,
  UNIQUE(tenant_id,id),
  request_id uuid NOT NULL,
  user_id uuid NOT NULL,
  score smallint NOT NULL CHECK(score BETWEEN 1 AND 5),
  comment text NOT NULL DEFAULT '' CHECK(length(comment)<=2000),
  UNIQUE(tenant_id,request_id),
  FOREIGN KEY(tenant_id,brand_id,request_id,user_id)
    REFERENCES public.service_requests(tenant_id,brand_id,id,requester_id)
);
CREATE INDEX request_ratings_by_date ON public.request_ratings(tenant_id,brand_id,created_at);
SELECT public.secure_tenant_table('public.request_ratings','SELECT, INSERT');
