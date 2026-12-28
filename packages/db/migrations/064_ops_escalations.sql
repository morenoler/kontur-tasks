-- S2-03. Один долговечный план вызовов на инцидент. Вручение в приложении
-- фиксируется в той же транзакции, что и результат ступени.
ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK(kind IN ('ASSIGNED','MENTIONED','WORKFLOW','APPROVAL','PARTICIPATING','WATCHING','INCIDENT'));

CREATE TABLE public.incident_escalations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  incident_id uuid NOT NULL,
  policy_id uuid NOT NULL,
  actor_id uuid NOT NULL,
  recipient_id uuid,
  step text NOT NULL CHECK(step IN ('ON_CALL','BACKUP','OWNER')),
  channel text NOT NULL CHECK(channel='IN_APP'),
  result text NOT NULL CHECK(result IN ('PENDING','SENT','BLOCKED','CANCELLED')),
  scheduled_at timestamptz NOT NULL,
  processed_at timestamptz,
  sent_at timestamptz,
  notification_id uuid,
  CHECK((result='SENT')=(notification_id IS NOT NULL)),
  CHECK((result='SENT')=(sent_at IS NOT NULL)),
  CHECK(result<>'SENT' OR (recipient_id IS NOT NULL AND sent_at>=scheduled_at AND sent_at=processed_at)),
  CHECK((result='PENDING')=(processed_at IS NULL)),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,incident_id,step), UNIQUE(tenant_id,notification_id),
  FOREIGN KEY(tenant_id,incident_id) REFERENCES public.incident_details(tenant_id,id),
  FOREIGN KEY(tenant_id,policy_id) REFERENCES public.escalation_policies(tenant_id,id),
  FOREIGN KEY(tenant_id,actor_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,recipient_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,notification_id) REFERENCES public.notifications(tenant_id,id)
);
CREATE INDEX incident_escalations_pending ON public.incident_escalations(tenant_id,scheduled_at,incident_id)
  WHERE result='PENDING';
SELECT public.secure_tenant_table('public.incident_escalations','SELECT, INSERT, UPDATE');

CREATE FUNCTION public.guard_incident_escalation() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  IF OLD.result<>'PENDING' OR NEW.result='PENDING' OR
     (NEW.id,NEW.tenant_id,NEW.incident_id,NEW.policy_id,NEW.actor_id,NEW.recipient_id,NEW.step,NEW.channel,NEW.scheduled_at)
       IS DISTINCT FROM
     (OLD.id,OLD.tenant_id,OLD.incident_id,OLD.policy_id,OLD.actor_id,OLD.recipient_id,OLD.step,OLD.channel,OLD.scheduled_at)
  THEN RAISE EXCEPTION 'immutable escalation step' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_incident_escalation() FROM PUBLIC;
CREATE TRIGGER incident_escalations_guard BEFORE UPDATE ON public.incident_escalations
  FOR EACH ROW EXECUTE FUNCTION public.guard_incident_escalation();
