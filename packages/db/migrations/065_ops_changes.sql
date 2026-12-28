-- S2-06. Only an explicitly issued deployment scope can start a pipeline.
-- Existing PATs and connection scopes retain their previous permissions.
ALTER TABLE public.personal_tokens DROP CONSTRAINT personal_tokens_scopes_check;
ALTER TABLE public.personal_tokens ADD CONSTRAINT personal_tokens_scopes_check
  CHECK(cardinality(scopes) BETWEEN 1 AND 3 AND scopes <@ ARRAY['read','write','deploy']
    AND array_position(scopes,NULL) IS NULL);

CREATE TABLE public.change_windows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  service_id uuid NOT NULL,
  author_id uuid NOT NULL,
  round integer NOT NULL DEFAULT 1 CHECK(round>0),
  environment text NOT NULL CHECK(environment ~ '^[a-z0-9][a-z0-9._-]{0,62}$'),
  artifact_ref text NOT NULL CHECK(char_length(artifact_ref) BETWEEN 1 AND 512 AND artifact_ref !~ '[[:space:][:cntrl:]]'),
  risk text NOT NULL CHECK(risk IN ('LOW','MEDIUM','HIGH')),
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL CHECK(end_at>start_at),
  verification_plan text NOT NULL CHECK(char_length(btrim(verification_plan)) BETWEEN 1 AND 10000),
  rollback_plan text NOT NULL CHECK(char_length(btrim(rollback_plan)) BETWEEN 1 AND 10000),
  state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','REJECTED','RESERVED','RUNNING','VERIFIED','ROLLED_BACK')),
  run_id uuid,
  started_at timestamptz CHECK(started_at >= start_at AND started_at < end_at),
  finished_at timestamptz CHECK(finished_at >= started_at),
  result text CHECK(char_length(btrim(result)) BETWEEN 1 AND 10000),
  CHECK((state IN ('RUNNING','VERIFIED','ROLLED_BACK'))=(started_at IS NOT NULL)),
  CHECK((run_id IS NULL)=(started_at IS NULL)),
  CHECK((state IN ('VERIFIED','ROLLED_BACK'))=(finished_at IS NOT NULL)),
  CHECK((result IS NULL)=(finished_at IS NULL)),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,issue_id), UNIQUE(tenant_id,run_id),
  FOREIGN KEY(tenant_id,project_id,service_id) REFERENCES public.services(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,issue_id) REFERENCES public.issues(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,author_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX change_service ON public.change_windows(tenant_id,service_id,id);
CREATE INDEX change_reserved ON public.change_windows(tenant_id,service_id,environment,start_at,end_at)
  WHERE state IN ('RESERVED','RUNNING','VERIFIED','ROLLED_BACK');
SELECT public.secure_tenant_table('public.change_windows','SELECT, INSERT, UPDATE');

-- One immutable snapshot per proposed revision. Voters remain attached to
-- that exact revision even after a later edit releases a reservation.
CREATE TABLE public.change_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  change_id uuid NOT NULL,
  round integer NOT NULL CHECK(round>0),
  parameters jsonb NOT NULL CHECK(jsonb_typeof(parameters)='object'),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,change_id,round),
  FOREIGN KEY(tenant_id,change_id) REFERENCES public.change_windows(tenant_id,id)
);
SELECT public.secure_tenant_table('public.change_rounds','SELECT, INSERT');

CREATE TABLE public.change_voters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  change_id uuid NOT NULL,
  round integer NOT NULL CHECK(round>0),
  user_id uuid NOT NULL,
  decision text CHECK(decision IN ('APPROVE','REJECT')),
  comment text CHECK(char_length(btrim(comment)) BETWEEN 1 AND 2000),
  voted_at timestamptz,
  CHECK((decision IS NULL)=(voted_at IS NULL) AND (comment IS NULL OR voted_at IS NOT NULL)),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,change_id,round,user_id),
  FOREIGN KEY(tenant_id,change_id,round) REFERENCES public.change_rounds(tenant_id,change_id,round),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.change_voters','SELECT, INSERT, UPDATE');

CREATE FUNCTION public.guard_change_vote() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  IF TG_OP='UPDATE' AND (
    OLD.decision IS NOT NULL OR NEW.decision IS NULL OR
    (NEW.tenant_id,NEW.id,NEW.change_id,NEW.round,NEW.user_id)
      IS DISTINCT FROM (OLD.tenant_id,OLD.id,OLD.change_id,OLD.round,OLD.user_id)
  ) THEN RAISE EXCEPTION 'immutable vote' USING ERRCODE='23514'; END IF;
  PERFORM FROM public.change_windows c
    WHERE c.tenant_id=NEW.tenant_id AND c.id=NEW.change_id AND c.round=NEW.round
      AND c.author_id<>NEW.user_id AND c.state='PENDING' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'not an eligible change voter' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_change_vote() FROM PUBLIC;
CREATE TRIGGER change_vote BEFORE INSERT OR UPDATE ON public.change_voters
  FOR EACH ROW EXECUTE FUNCTION public.guard_change_vote();

CREATE FUNCTION public.guard_change_window() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  IF TG_OP='INSERT' THEN
    IF NEW.state<>'PENDING' OR NEW.round<>1 THEN
      RAISE EXCEPTION 'change requires initial review' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.tenant_id,NEW.id,NEW.project_id,NEW.issue_id,NEW.author_id) IS DISTINCT FROM
     (OLD.tenant_id,OLD.id,OLD.project_id,OLD.issue_id,OLD.author_id)
     OR NEW.version<>OLD.version+1 THEN
    RAISE EXCEPTION 'immutable change identity' USING ERRCODE='23514';
  END IF;
  IF NEW.round=OLD.round+1 AND NEW.state='PENDING' AND OLD.state IN ('PENDING','REJECTED','RESERVED') THEN
    RETURN NEW;
  END IF;
  IF NEW.round<>OLD.round OR
    (NEW.service_id,NEW.environment,NEW.artifact_ref,NEW.risk,NEW.start_at,NEW.end_at,NEW.verification_plan,NEW.rollback_plan)
      IS DISTINCT FROM
    (OLD.service_id,OLD.environment,OLD.artifact_ref,OLD.risk,OLD.start_at,OLD.end_at,OLD.verification_plan,OLD.rollback_plan)
    OR NOT (
      (OLD.state='PENDING' AND NEW.state IN ('PENDING','REJECTED','RESERVED'))
      OR (OLD.state='RESERVED' AND NEW.state='RUNNING')
      OR (OLD.state='RUNNING' AND NEW.state IN ('VERIFIED','ROLLED_BACK')
          AND NEW.run_id=OLD.run_id AND NEW.started_at=OLD.started_at)
    )
  THEN RAISE EXCEPTION 'change requires a new review' USING ERRCODE='23514'; END IF;
  IF NEW.state='RESERVED' THEN
    IF NOT EXISTS (
      SELECT FROM public.change_voters v
      WHERE v.tenant_id=NEW.tenant_id AND v.change_id=NEW.id AND v.round=NEW.round
      HAVING count(*)=CASE WHEN NEW.risk='HIGH' THEN 2 ELSE 1 END
        AND count(*) FILTER(WHERE v.decision='APPROVE')=count(*)
    ) THEN RAISE EXCEPTION 'change quorum not reached' USING ERRCODE='23514'; END IF;
    -- Serialize on a stable parent even when no previous reservation exists.
    -- A second statement observes the first commit after waiting on the lock.
    PERFORM FROM public.services WHERE tenant_id=NEW.tenant_id AND id=NEW.service_id FOR NO KEY UPDATE;
    IF EXISTS (
      SELECT FROM public.change_windows other WHERE other.tenant_id=NEW.tenant_id AND other.id<>NEW.id
        AND other.service_id=NEW.service_id AND other.environment=NEW.environment
        AND other.state IN ('RESERVED','RUNNING','VERIFIED','ROLLED_BACK')
        AND other.start_at<NEW.end_at AND NEW.start_at<other.end_at
    ) THEN RAISE EXCEPTION 'change window overlap' USING ERRCODE='23P01'; END IF;
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_change_window() FROM PUBLIC;
CREATE TRIGGER change_window BEFORE INSERT OR UPDATE ON public.change_windows
  FOR EACH ROW EXECUTE FUNCTION public.guard_change_window();
