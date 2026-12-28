-- Membership is global within a tenant. Only standard issues own intervals.
-- A child inherits the active interval of its parent when the board is read.
CREATE TABLE public.sprints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  board_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  goal text NOT NULL DEFAULT '' CHECK(length(goal) <= 4000),
  state text NOT NULL DEFAULT 'PLANNED' CHECK(state IN ('PLANNED','ACTIVE','CLOSED')),
  starts_at timestamptz,
  ends_at timestamptz,
  started_at timestamptz,
  closed_at timestamptz,
  estimate_unit text CHECK (estimate_unit IN ('POINTS','SECONDS','COUNT')),
  event_seq bigint NOT NULL DEFAULT 0 CHECK (event_seq >= 0),
  CHECK ((starts_at IS NULL) = (ends_at IS NULL)),
  CHECK (starts_at < ends_at),
  CHECK (state='PLANNED' OR starts_at IS NOT NULL),
  CHECK ((state='PLANNED') = (started_at IS NULL)),
  CHECK ((state='PLANNED') = (estimate_unit IS NULL)),
  CHECK ((state='CLOSED') = (closed_at IS NOT NULL)),
  CHECK (closed_at >= started_at),
  FOREIGN KEY (tenant_id,board_id) REFERENCES public.boards(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE INDEX board_sprints ON public.sprints(tenant_id,board_id,state,id);
SELECT public.secure_tenant_table('public.sprints','SELECT, INSERT, UPDATE');

CREATE TABLE public.sprint_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  sprint_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  joined_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  left_at timestamptz,
  CHECK (left_at >= joined_at),
  FOREIGN KEY (tenant_id,sprint_id) REFERENCES public.sprints(tenant_id,id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  UNIQUE (tenant_id,id)
);
CREATE UNIQUE INDEX current_issue_sprint ON public.sprint_memberships(tenant_id,issue_id) WHERE left_at IS NULL;
CREATE INDEX sprint_periods ON public.sprint_memberships(tenant_id,sprint_id,issue_id,left_at);
SELECT public.secure_tenant_table('public.sprint_memberships','SELECT, INSERT, UPDATE');

CREATE TABLE public.sprint_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  sprint_id uuid NOT NULL,
  issue_id uuid NOT NULL,
  seq bigint NOT NULL CHECK (seq>0),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  event_type text NOT NULL CHECK(event_type IN ('START','JOIN','LEAVE','REESTIMATE','STATUS','PROGRESS','FINISH')),
  before_data jsonb,
  after_data jsonb,
  CHECK (before_data IS NOT NULL OR after_data IS NOT NULL),
  FOREIGN KEY (tenant_id,sprint_id) REFERENCES public.sprints(tenant_id,id),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  UNIQUE (tenant_id,sprint_id,seq),
  UNIQUE (tenant_id,id)
);
CREATE INDEX sprint_snapshots ON public.sprint_events(tenant_id,sprint_id,event_type,issue_id);
SELECT public.secure_tenant_table('public.sprint_events','SELECT, INSERT');

-- The counter belongs to the sprint. Issue updates do not advance its public
-- version, which is reserved for configuration, state and membership changes.
CREATE FUNCTION public.number_sprint_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  UPDATE public.sprints SET event_seq=event_seq+1
    WHERE tenant_id=NEW.tenant_id AND id=NEW.sprint_id AND state='ACTIVE'
    RETURNING event_seq INTO STRICT NEW.seq;
  RETURN NEW;
END $$;
CREATE TRIGGER number_sprint_event BEFORE INSERT ON public.sprint_events
  FOR EACH ROW EXECUTE FUNCTION public.number_sprint_event();

CREATE FUNCTION public.sprint_measure(item public.issues, unit text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
  SELECT jsonb_build_object(
    'status_id',item.status_id, 'category',s.category, 'resolution_id',item.resolution_id,
    'estimate',CASE unit WHEN 'COUNT' THEN 1 WHEN 'SECONDS' THEN item.original_seconds ELSE item.points END,
    'remaining_seconds', item.remaining_seconds, 'flagged',item.flagged
  ) FROM public.statuses s WHERE s.tenant_id=item.tenant_id AND s.id=item.status_id
$$;

-- One path for manual edits, transitions, worklogs and workflow migrations.
-- No issue text or user names are retained in the measurements.
CREATE FUNCTION public.record_sprint_change() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  iteration uuid;
  unit text;
  prior jsonb;
  current_value jsonb;
  revised jsonb;
BEGIN
  SELECT s.id,s.estimate_unit INTO iteration,unit
    FROM public.sprint_memberships m JOIN public.sprints s ON s.tenant_id=m.tenant_id AND s.id=m.sprint_id
    WHERE m.tenant_id=NEW.tenant_id AND m.issue_id=NEW.id AND m.left_at IS NULL AND s.state='ACTIVE'
    FOR UPDATE OF s;
  IF NOT FOUND THEN RETURN NEW; END IF;
  prior:=public.sprint_measure(OLD,unit);
  current_value:=public.sprint_measure(NEW,unit);
  IF prior->'estimate' IS DISTINCT FROM current_value->'estimate' THEN
    revised:=jsonb_set(prior,'{estimate}',current_value->'estimate');
    INSERT INTO public.sprint_events(tenant_id,sprint_id,issue_id,event_type,before_data,after_data)
      VALUES (NEW.tenant_id,iteration,NEW.id,'REESTIMATE',prior,revised);
    prior:=revised;
  END IF;
  IF prior IS DISTINCT FROM current_value THEN
    INSERT INTO public.sprint_events(tenant_id,sprint_id,issue_id,event_type,before_data,after_data)
      VALUES (NEW.tenant_id,iteration,NEW.id,
        CASE WHEN (OLD.status_id,OLD.resolution_id) IS DISTINCT FROM (NEW.status_id,NEW.resolution_id)
         THEN 'STATUS' ELSE 'PROGRESS' END,prior,current_value);
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER issue_sprint_change
  AFTER UPDATE OF points,original_seconds,remaining_seconds,flagged,status_id,resolution_id ON public.issues
  FOR EACH ROW EXECUTE FUNCTION public.record_sprint_change();

REVOKE ALL ON FUNCTION public.number_sprint_event(),public.record_sprint_change(),
  public.sprint_measure(public.issues,text) FROM PUBLIC;
DO $grant$
DECLARE app_role name:=current_setting('kontur.migration_role');
BEGIN
 EXECUTE format('GRANT EXECUTE ON FUNCTION public.sprint_measure(public.issues,text) TO %I',app_role);
END $grant$;

-- An open sprint uses the current issue, independent of the board filter.
-- FINISH is the sole source for the final set after transfer.
CREATE VIEW public.sprint_items WITH (security_invoker=true) AS
  SELECT m.tenant_id,m.sprint_id,m.issue_id,
    public.sprint_measure(i,coalesce(s.estimate_unit,b.estimate_unit)) AS measure
  FROM public.sprint_memberships m
  JOIN public.issues i ON i.tenant_id=m.tenant_id AND i.id=m.issue_id
  JOIN public.sprints s ON s.tenant_id=m.tenant_id AND s.id=m.sprint_id
  JOIN public.boards b ON b.tenant_id=s.tenant_id AND b.id=s.board_id
  WHERE m.left_at IS NULL AND s.state<>'CLOSED'
  UNION ALL
  SELECT e.tenant_id,e.sprint_id,e.issue_id,e.after_data
    FROM public.sprint_events e JOIN public.sprints s ON s.tenant_id=e.tenant_id AND s.id=e.sprint_id
    WHERE e.event_type='FINISH' AND s.state='CLOSED';
DO $grant$
BEGIN
  EXECUTE format('GRANT SELECT ON public.sprint_items TO %I',current_setting('kontur.migration_role'));
END $grant$;
