CREATE TABLE public.portal_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(tenant_id,id),
  brand_id uuid NOT NULL,
  portal_id uuid NOT NULL,
  request_id uuid,
  form_revision_id uuid,
  uploader_id uuid NOT NULL,
  audience text NOT NULL CHECK(audience IN ('CUSTOMER','AGENT')),
  filename text NOT NULL CHECK(char_length(filename) BETWEEN 1 AND 200),
  media_type text NOT NULL,
  size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 1 AND 26214400),
  object_key text NOT NULL,
  state text NOT NULL DEFAULT 'PENDING' CHECK(state IN ('PENDING','SCANNING','READY','REJECTED')),
  reason text CHECK(reason IN ('EXPIRED','ACCESS_CHANGED','TYPE_MISMATCH','INFECTED','SIZE_MISMATCH','CHECKSUM')),
  attachment_id uuid,
  CHECK((state='REJECTED')=(reason IS NOT NULL)),
  CHECK(attachment_id IS NULL OR state='READY'),
  CHECK(num_nonnulls(request_id,form_revision_id)=1),
  CHECK(audience='CUSTOMER' OR request_id IS NOT NULL),
  UNIQUE(tenant_id,object_key),
  UNIQUE(tenant_id,attachment_id),
  FOREIGN KEY(tenant_id,brand_id,portal_id) REFERENCES public.portals(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,brand_id,request_id) REFERENCES public.service_requests(tenant_id,brand_id,id),
  FOREIGN KEY(tenant_id,form_revision_id) REFERENCES public.form_revisions(tenant_id,id),
  FOREIGN KEY(tenant_id,uploader_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,object_key) REFERENCES public.attachment_objects(tenant_id,object_key),
  FOREIGN KEY(tenant_id,attachment_id) REFERENCES public.attachments(tenant_id,id)
);
CREATE INDEX portal_upload_owner ON public.portal_uploads(tenant_id,uploader_id,id) WHERE attachment_id IS NULL;
SELECT public.secure_tenant_table('public.portal_uploads','SELECT, INSERT, UPDATE');

-- Only a newly visible file (or removal) changes the public view. Files
-- uploaded to internal notes must leave both the version and dates unchanged.
CREATE FUNCTION public.portal_file_visibility() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
 visible_before boolean:=false;
 visible_after boolean:=NEW.state='READY' AND NEW.deleted_at IS NULL;
BEGIN
 IF TG_OP='UPDATE' THEN visible_before:=OLD.state='READY' AND OLD.deleted_at IS NULL; END IF;
 IF NEW.kind<>'FILE' OR visible_before=visible_after THEN RETURN NULL; END IF;
 IF (NEW.comment_id IS NOT NULL AND EXISTS(
    SELECT FROM public.comments c WHERE c.tenant_id=NEW.tenant_id AND c.issue_id=NEW.issue_id
      AND c.id=NEW.comment_id AND c.visibility='SHARED' AND c.deleted_at IS NULL))
   OR (NEW.comment_id IS NULL AND EXISTS(
    SELECT FROM public.portal_uploads u WHERE u.tenant_id=NEW.tenant_id AND u.attachment_id=NEW.id
      AND u.form_revision_id IS NOT NULL)) THEN
    UPDATE public.service_requests SET version=version+1,updated_at=clock_timestamp()
      WHERE tenant_id=NEW.tenant_id AND issue_id=NEW.issue_id;
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.portal_file_visibility() FROM PUBLIC;
CREATE TRIGGER portal_file_changed AFTER INSERT OR UPDATE OF state,deleted_at ON public.attachments
 FOR EACH ROW EXECUTE FUNCTION public.portal_file_visibility();
