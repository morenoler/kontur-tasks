-- The worker claims only tenant-visible jobs. Expired leases are terminal,
-- so a lost reply cannot cause a second inference or an automatic write.
CREATE TABLE public.ai_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  actor_id uuid NOT NULL,
  project_id uuid NOT NULL,
  settings_id uuid NOT NULL,
  policy_version bigint NOT NULL CHECK(policy_version>0),
  mode text NOT NULL CHECK(mode IN ('NOTES','SEARCH','EDITOR','SUMMARY','AGENT')),
  state text NOT NULL CHECK(state IN ('CREATED','RUNNING','AWAITING_REVIEW','APPLIED','FAILED','CANCELLED')),
  request jsonb,
  source_hash text NOT NULL CHECK(source_hash ~ '^[0-9a-f]{64}$'),
  review jsonb,
  failure text CHECK(failure IN ('UNAVAILABLE','TIMEOUT','INTERRUPTED','INVALID_RESPONSE','STALE_SOURCE','EXPIRED','ACCESS_CHANGED','QUOTA_EXCEEDED')),
  expires_at timestamptz,
  lease_until timestamptz,
  purge_after timestamptz NOT NULL,
  CHECK ((state='RUNNING') = (lease_until IS NOT NULL)),
  CHECK ((state='FAILED') = (failure IS NOT NULL)),
  CHECK ((state IN ('CREATED','RUNNING','AWAITING_REVIEW'))=(request IS NOT NULL)),
  CHECK ((state='AWAITING_REVIEW')=(expires_at IS NOT NULL)),
  CHECK ((state='AWAITING_REVIEW')=(review IS NOT NULL)),
  CHECK (request IS NULL OR (jsonb_typeof(request)='object' AND request->>'mode'=mode)),
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY (tenant_id,settings_id) REFERENCES public.ai_settings(tenant_id,id)
);
SELECT public.secure_tenant_table('public.ai_sessions','SELECT, INSERT, UPDATE, DELETE');
CREATE INDEX ai_session_queue ON public.ai_sessions(tenant_id,created_at,id) WHERE state='CREATED';
CREATE INDEX ai_session_actor ON public.ai_sessions(tenant_id,actor_id,created_at DESC,id DESC);
CREATE INDEX ai_session_expiry ON public.ai_sessions(tenant_id,purge_after);
CREATE INDEX ai_session_lease ON public.ai_sessions(tenant_id,lease_until) WHERE state='RUNNING';
CREATE INDEX ai_review_expiry ON public.ai_sessions(tenant_id,expires_at) WHERE state='AWAITING_REVIEW';

CREATE TABLE public.ai_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  session_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  issue_version bigint NOT NULL CHECK(issue_version>0),
  UNIQUE (tenant_id,session_id,issue_id),
  FOREIGN KEY (tenant_id,session_id) REFERENCES public.ai_sessions(tenant_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id) ON DELETE CASCADE
);
SELECT public.secure_tenant_table('public.ai_targets','SELECT, INSERT');
CREATE INDEX ai_issue_targets ON public.ai_targets(tenant_id,issue_id);

CREATE TABLE public.ai_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  session_id uuid NOT NULL,
  position integer NOT NULL CHECK(position BETWEEN 0 AND 24),
  action jsonb,
  CHECK(action IS NULL OR (jsonb_typeof(action)='object' AND (action->>'id')::uuid=id)),
  UNIQUE(tenant_id,session_id,position),
  UNIQUE(tenant_id,session_id,id),
  FOREIGN KEY(tenant_id,session_id) REFERENCES public.ai_sessions(tenant_id,id) ON DELETE CASCADE
);
SELECT public.secure_tenant_table('public.ai_proposals','SELECT, INSERT, UPDATE');

CREATE TABLE public.ai_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  session_id uuid NOT NULL,
  proposal_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  digest text NOT NULL CHECK(digest ~ '^[0-9a-f]{64}$'),
  result jsonb NOT NULL CHECK(jsonb_typeof(result)='object'),
  UNIQUE(tenant_id,proposal_id),
  FOREIGN KEY (tenant_id,session_id,proposal_id) REFERENCES public.ai_proposals(tenant_id,session_id,id) ON DELETE CASCADE,
  FOREIGN KEY (tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.ai_approvals','SELECT, INSERT');
CREATE INDEX ai_session_approvals ON public.ai_approvals(tenant_id,session_id);

-- No prompts, outputs or account identifiers in metering records. Preserve
-- actual rates for the day of the request even after a model or price change.
CREATE TABLE public.ai_usage (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  request_id uuid NOT NULL,
  channel text NOT NULL CHECK(channel IN ('WORKSPACE','PORTAL')),
  model text NOT NULL,
  currency text NOT NULL CHECK(currency ~ '^[A-Z]{3}$'),
  input_per_million integer NOT NULL CHECK(input_per_million BETWEEN 0 AND 100000000),
  output_per_million integer NOT NULL CHECK(output_per_million BETWEEN 0 AND 100000000),
  input_tokens integer CHECK(input_tokens BETWEEN 0 AND 10000000),
  output_tokens integer CHECK(output_tokens BETWEEN 0 AND 10000000),
  metered_at timestamptz,
  CHECK ((input_tokens IS NULL)=(output_tokens IS NULL)),
  CHECK ((input_tokens IS NULL)=(metered_at IS NULL)),
  UNIQUE(tenant_id,request_id)
);
SELECT public.secure_tenant_table('public.ai_usage','SELECT, INSERT, UPDATE, DELETE');
CREATE INDEX ai_usage_day ON public.ai_usage(tenant_id,created_at DESC);

-- Dialog quotas use a separate key and are never derived from token costs.
CREATE TABLE public.ai_dialog_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  dialog_id uuid NOT NULL,
  UNIQUE(tenant_id,dialog_id)
);
SELECT public.secure_tenant_table('public.ai_dialog_charges','SELECT, INSERT, DELETE');
CREATE INDEX ai_dialog_charges_period ON public.ai_dialog_charges(tenant_id,created_at DESC);
