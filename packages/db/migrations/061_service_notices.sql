-- Store only recipient and references. No cached text or bearer links.
CREATE TABLE public.portal_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  request_id uuid NOT NULL,
  user_id uuid NOT NULL,
  approval_id uuid,
  comment_id uuid,
  CHECK(num_nonnulls(approval_id,comment_id)=1),
  UNIQUE(tenant_id,user_id,approval_id), UNIQUE(tenant_id,user_id,comment_id),
  FOREIGN KEY(tenant_id,request_id) REFERENCES public.service_requests(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,approval_id) REFERENCES public.approvals(tenant_id,id),
  FOREIGN KEY(tenant_id,comment_id) REFERENCES public.comments(tenant_id,id)
);

-- Hand off to the common queue. Its leases and dead-letter policy also
-- protect against duplicate delivery after an ambiguous SMTP response.
CREATE FUNCTION public.dispatch_portal_mail() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE event_uuid uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM public.users u WHERE u.id=NEW.user_id
    AND u.preferences->'email'='true'::jsonb AND u.email_verified_at IS NOT NULL) THEN RETURN NULL; END IF;
 INSERT INTO public.outbox_events(tenant_id,aggregate_type,aggregate_id,aggregate_version,correlation_id,event_type,payload)
 VALUES(NEW.tenant_id,'portal_notice',NEW.id,NEW.version,gen_random_uuid(),'portal_notice.created','{}')
 RETURNING id INTO event_uuid;
 INSERT INTO public.deliveries(tenant_id,event_id,consumer)
 VALUES(NEW.tenant_id,event_uuid,'notice-email');
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.dispatch_portal_mail() FROM PUBLIC;
CREATE TRIGGER dispatch_portal_mail AFTER INSERT ON public.portal_notices
 FOR EACH ROW EXECUTE FUNCTION public.dispatch_portal_mail();
SELECT public.secure_tenant_table('public.portal_notices','SELECT, INSERT');

CREATE FUNCTION public.queue_portal_approval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public.portal_notices(tenant_id,user_id,request_id,approval_id)
 SELECT r.tenant_id,NEW.user_id,r.id,a.id
 FROM public.approvals a
 JOIN public.service_requests r ON r.tenant_id=a.tenant_id AND r.issue_id=a.issue_id
 JOIN public.customer_profiles c ON c.tenant_id=r.tenant_id AND c.brand_id=r.brand_id
 WHERE a.tenant_id=NEW.tenant_id AND a.id=NEW.approval_id AND c.user_id=NEW.user_id AND c.active;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.queue_portal_approval() FROM PUBLIC;
CREATE TRIGGER notify_portal_voter AFTER INSERT ON public.approval_voters
 FOR EACH ROW EXECUTE FUNCTION public.queue_portal_approval();

CREATE FUNCTION public.queue_portal_comment() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO public.portal_notices(tenant_id,user_id,request_id,comment_id)
 SELECT r.tenant_id,c.user_id,r.id,NEW.id
 FROM public.service_requests r
 JOIN public.customer_profiles c ON c.tenant_id=r.tenant_id AND c.brand_id=r.brand_id
 WHERE r.tenant_id=NEW.tenant_id AND r.issue_id=NEW.issue_id AND c.active AND c.user_id<>NEW.author_id
 AND (r.requester_id=c.user_id
   OR EXISTS(SELECT FROM public.request_participants a
       WHERE a.tenant_id=r.tenant_id AND a.request_id=r.id AND a.user_id=c.user_id)
   OR EXISTS(SELECT FROM public.customer_org_members m
       JOIN public.customer_orgs o ON o.tenant_id=m.tenant_id AND m.org_id=o.id AND o.active
       WHERE m.tenant_id=r.tenant_id AND m.org_id=r.shared_org_id AND m.user_id=c.user_id));
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.queue_portal_comment() FROM PUBLIC;
CREATE TRIGGER notify_portal_comment AFTER INSERT ON public.comments
 FOR EACH ROW WHEN(NEW.visibility='SHARED' AND NEW.deleted_at IS NULL)
 EXECUTE FUNCTION public.queue_portal_comment();
