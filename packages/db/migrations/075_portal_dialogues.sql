-- The conversation belongs to one verified customer of one brand. The
-- request link outlives the transcript so delayed retries cannot open tickets.
CREATE TABLE public.service_dialogues (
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
  form_revision_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  state text NOT NULL CHECK(state IN ('QUEUED','RUNNING','ANSWERED','REVIEW','TRANSFERRED')),
  reason text CHECK(reason IN ('BY_CUSTOMER','NO_SOURCE','LIMIT','UNAVAILABLE','SENSITIVE','SOURCE_CHANGED','FORM_CHANGED')),
  turn_count integer NOT NULL CHECK(turn_count BETWEEN 1 AND 12),
  policy_version bigint CHECK(policy_version>0),
  deadline timestamptz,
  purge_after timestamptz NOT NULL,
  request_id uuid,
  UNIQUE(tenant_id,request_id),
  CHECK((state='TRANSFERRED')=(request_id IS NOT NULL)),
  CHECK((state IN ('REVIEW','TRANSFERRED'))=(reason IS NOT NULL)),
  CHECK((state IN ('QUEUED','RUNNING'))=(deadline IS NOT NULL)),
  CHECK(state IN ('REVIEW','TRANSFERRED') OR policy_version IS NOT NULL),
  FOREIGN KEY(tenant_id,brand_id,portal_id,project_id,request_type_id)
    REFERENCES public.request_types(tenant_id,brand_id,portal_id,project_id,id),
  FOREIGN KEY(tenant_id,form_revision_id) REFERENCES public.form_revisions(tenant_id,id),
  FOREIGN KEY(tenant_id,brand_id,customer_id) REFERENCES public.customer_profiles(tenant_id,brand_id,user_id),
  FOREIGN KEY(tenant_id,brand_id,request_id) REFERENCES public.service_requests(tenant_id,brand_id,id)
);
SELECT public.secure_tenant_table('public.service_dialogues','SELECT, INSERT, UPDATE, DELETE');
CREATE INDEX dialogue_queue ON public.service_dialogues(tenant_id,updated_at,id) WHERE state='QUEUED';
CREATE INDEX dialogue_expiry ON public.service_dialogues(tenant_id,purge_after);
CREATE INDEX dialogue_timeout ON public.service_dialogues(tenant_id,deadline) WHERE deadline IS NOT NULL;

CREATE TABLE public.service_dialogue_turns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  dialogue_id uuid NOT NULL,
  position integer NOT NULL CHECK(position BETWEEN 1 AND 12),
  question text CHECK(char_length(question) BETWEEN 1 AND 1500),
  candidate_ids uuid[] NOT NULL DEFAULT '{}' CHECK(cardinality(candidate_ids)<=5),
  quote text CHECK(char_length(quote) BETWEEN 1 AND 1000),
  article_id uuid,
  revision_id uuid,
  UNIQUE(tenant_id,dialogue_id,position),
  CHECK((quote IS NULL)=(revision_id IS NULL) AND (quote IS NULL)=(article_id IS NULL)),
  CHECK(quote IS NULL OR question IS NOT NULL),
  FOREIGN KEY(tenant_id,dialogue_id) REFERENCES public.service_dialogues(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY(tenant_id,article_id,revision_id) REFERENCES public.article_revisions(tenant_id,article_id,id)
);
SELECT public.secure_tenant_table('public.service_dialogue_turns','SELECT, INSERT, UPDATE, DELETE');
