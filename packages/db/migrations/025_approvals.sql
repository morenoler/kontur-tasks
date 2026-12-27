-- Rules are part of the published workflow revision. The reference includes
-- the source status, so neither outcome can point outside this state.
ALTER TABLE public.transitions ADD UNIQUE (tenant_id,workflow_version_id,from_status_id,id);
CREATE TABLE public.approval_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  workflow_version_id uuid NOT NULL,
  status_id uuid NOT NULL,
  policy text NOT NULL CHECK(policy IN ('ALL','QUORUM')),
  quorum integer NOT NULL,
  voters_source uuid[] NOT NULL CHECK(cardinality(voters_source) BETWEEN 1 AND 100),
  approve_transition_id uuid NOT NULL,
  reject_transition_id uuid NOT NULL,
  approve_resolution_id uuid,
  reject_resolution_id uuid,
  cancel_transition_ids uuid[] NOT NULL DEFAULT '{}',
  CHECK(quorum BETWEEN 1 AND cardinality(voters_source)),
  CHECK(policy <> 'ALL' OR quorum=cardinality(voters_source)),
  CHECK(approve_transition_id<>reject_transition_id),
  CHECK(NOT (approve_transition_id=ANY(cancel_transition_ids) OR reject_transition_id=ANY(cancel_transition_ids))),
  FOREIGN KEY(tenant_id,workflow_version_id,status_id,approve_transition_id)
    REFERENCES public.transitions(tenant_id,workflow_version_id,from_status_id,id),
  FOREIGN KEY(tenant_id,workflow_version_id,status_id,reject_transition_id)
    REFERENCES public.transitions(tenant_id,workflow_version_id,from_status_id,id),
  FOREIGN KEY(tenant_id,approve_resolution_id) REFERENCES public.resolutions(tenant_id,id),
  FOREIGN KEY(tenant_id,reject_resolution_id) REFERENCES public.resolutions(tenant_id,id),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,workflow_version_id,status_id)
);
SELECT public.secure_tenant_table('public.approval_rules','SELECT, INSERT');

CREATE TABLE public.approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  rule_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  round integer NOT NULL CHECK(round>0),
  state text NOT NULL DEFAULT 'OPEN' CHECK(state IN ('OPEN','APPROVED','REJECTED','CANCELLED')),
  policy text NOT NULL CHECK(policy IN ('ALL','QUORUM')),
  quorum integer NOT NULL CHECK(quorum BETWEEN 1 AND 100),
  CHECK((state='OPEN')=(closed_at IS NULL)),
  FOREIGN KEY(tenant_id,rule_id) REFERENCES public.approval_rules(tenant_id,id),
  FOREIGN KEY(tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,issue_id,round)
);
CREATE UNIQUE INDEX one_open_approval ON public.approvals(tenant_id,issue_id) WHERE state='OPEN';
CREATE INDEX approvals_by_rule ON public.approvals(tenant_id,rule_id);
SELECT public.secure_tenant_table('public.approvals','SELECT, INSERT, UPDATE');

CREATE TABLE public.approval_voters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  approval_id uuid NOT NULL,
  user_id uuid NOT NULL,
  decision text CHECK(decision IN ('APPROVE','REJECT')),
  comment text CHECK(char_length(comment) BETWEEN 1 AND 4000),
  voted_at timestamptz,
  CHECK((decision IS NULL)=(voted_at IS NULL)),
  CHECK(decision IS NOT NULL OR comment IS NULL),
  FOREIGN KEY(tenant_id,approval_id) REFERENCES public.approvals(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  UNIQUE(tenant_id,id),
  UNIQUE(tenant_id,approval_id,user_id)
);
CREATE INDEX voter_inbox ON public.approval_voters(tenant_id,user_id,approval_id) WHERE decision IS NULL;
SELECT public.secure_tenant_table('public.approval_voters','SELECT, INSERT, UPDATE');
ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('ASSIGNED', 'MENTIONED', 'WORKFLOW','APPROVAL'));
