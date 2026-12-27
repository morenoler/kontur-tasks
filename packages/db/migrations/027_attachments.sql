-- A versioned private object may outlive one of its references (clone,
-- comment deletion, backup). No user-supplied filename enters its key.
CREATE TABLE public.attachment_objects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  object_key text NOT NULL,
  CHECK (object_key LIKE tenant_id::text || '/quarantine/%'),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  storage_version text CHECK (length(storage_version)>0 AND storage_version<>'null'),
  upload_key text,
  upload_fingerprint text,
  action text DEFAULT 'EXPIRE' CHECK (action IN ('EXPIRE','SCAN','PURGE')),
  attempt integer NOT NULL DEFAULT 0 CHECK(attempt>=0),
  next_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  lease_id uuid,
  lease_until timestamptz,
  purged_at timestamptz,
  CHECK ((upload_key IS NULL)=(upload_fingerprint IS NULL)),
  CHECK ((lease_id IS NULL)=(lease_until IS NULL)),
  CHECK (action<>'SCAN' OR storage_version IS NOT NULL),
  UNIQUE (tenant_id,id),
  UNIQUE (tenant_id,object_key)
);
CREATE INDEX attachment_due ON public.attachment_objects(tenant_id,next_at,id) WHERE action IS NOT NULL;
SELECT public.secure_tenant_table('public.attachment_objects','SELECT, INSERT, UPDATE');

CREATE TABLE public.attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  issue_id uuid NOT NULL,
  comment_id uuid,
  uploader_id uuid NOT NULL,
  selection_id uuid,
  kind text NOT NULL CHECK(kind IN ('FILE','LINK')),
  filename text NOT NULL CHECK(char_length(filename) BETWEEN 1 AND 200),
  size_bytes integer CHECK(size_bytes BETWEEN 1 AND 26214400),
  media_type text,
  object_key text,
  url text,
  state text NOT NULL CHECK(state IN ('PENDING','SCANNING','READY','REJECTED')),
  reason text CHECK (reason IN ('CHECKSUM','TYPE_MISMATCH','INFECTED','EXPIRED','SIZE_MISMATCH','ACCESS_CHANGED')),
  deleted_at timestamptz,
  CHECK ((state='REJECTED')=(reason IS NOT NULL)),
  CHECK ((kind='FILE' AND url IS NULL AND object_key IS NOT NULL AND size_bytes IS NOT NULL AND media_type IS NOT NULL)
    OR (kind='LINK' AND url IS NOT NULL AND url LIKE 'https://%' AND object_key IS NULL AND size_bytes IS NULL AND media_type IS NULL AND state='READY')),
  FOREIGN KEY (tenant_id,issue_id) REFERENCES public.issues(tenant_id,id),
  FOREIGN KEY (tenant_id,issue_id,comment_id) REFERENCES public.comments(tenant_id,issue_id,id),
  FOREIGN KEY (tenant_id,uploader_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY (tenant_id,object_key) REFERENCES public.attachment_objects(tenant_id,object_key),
  UNIQUE(tenant_id,id)
);
CREATE INDEX attachments_visible ON public.attachments(tenant_id,issue_id,comment_id,created_at,id) WHERE deleted_at IS NULL;
CREATE INDEX attachment_selection ON public.attachments(tenant_id,uploader_id,selection_id) WHERE selection_id IS NOT NULL;
CREATE INDEX attachment_references ON public.attachments(tenant_id,object_key) WHERE deleted_at IS NULL;
SELECT public.secure_tenant_table('public.attachments','SELECT, INSERT, UPDATE');

CREATE TABLE public.attachment_holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT now(),
  object_key text NOT NULL,
  expires_at timestamptz NOT NULL,
  FOREIGN KEY (tenant_id,object_key) REFERENCES public.attachment_objects(tenant_id,object_key),
  UNIQUE(tenant_id,id)
);
CREATE INDEX attachment_active_holds ON public.attachment_holds(tenant_id,object_key,expires_at);
SELECT public.secure_tenant_table('public.attachment_holds');

-- Reference creation and the last-reference check share the object lock.
-- A purge whose lease has already committed may have reached S3 by now.
CREATE FUNCTION public.check_file_reference() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
DECLARE obj public.attachment_objects%ROWTYPE;
BEGIN
  IF NEW.object_key IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO obj FROM public.attachment_objects
    WHERE tenant_id=NEW.tenant_id AND object_key=NEW.object_key FOR SHARE;
  IF NOT FOUND OR obj.purged_at IS NOT NULL OR obj.action='PURGE' THEN
    RAISE EXCEPTION 'Unavailable file reference' USING ERRCODE='23514';
  END IF;
  IF TG_TABLE_NAME='attachment_holds' THEN
    IF obj.storage_version IS NULL OR obj.action IS NOT NULL THEN
      RAISE EXCEPTION 'Storage not ready' USING ERRCODE='23514';
    END IF;
  ELSIF (NEW.state='PENDING' AND obj.action IS DISTINCT FROM 'EXPIRE')
    OR (NEW.state='READY' AND (obj.action IS NOT NULL OR obj.storage_version IS NULL)) THEN
    RAISE EXCEPTION 'Invalid attachment state' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.check_file_reference() FROM PUBLIC;
CREATE TRIGGER attachment_ref BEFORE INSERT OR UPDATE OF object_key ON public.attachments
  FOR EACH ROW EXECUTE FUNCTION public.check_file_reference();
CREATE TRIGGER hold_ref BEFORE INSERT OR UPDATE OF object_key,expires_at ON public.attachment_holds
  FOR EACH ROW EXECUTE FUNCTION public.check_file_reference();
