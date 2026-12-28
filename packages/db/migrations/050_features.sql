-- Профиль меняет доступность функций, сохраняя исходные данные модулей.
-- Отсутствие явной конфигурации сохраняет прежний набор возможностей.
CREATE TABLE public.tenant_features (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL UNIQUE REFERENCES public.tenants(id),
  version bigint NOT NULL CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  profile text NOT NULL CHECK (profile IN ('CORE','TEAM','SCALE','CUSTOM')),
  modules text[] NOT NULL CHECK (array_position(modules,NULL) IS NULL),
  UNIQUE (tenant_id,id)
);
SELECT public.secure_tenant_table('public.tenant_features','SELECT, INSERT, UPDATE');

CREATE TABLE public.quota_counters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resource text NOT NULL CHECK(resource IN ('ACTIVE_USERS','STORAGE_BYTES','JOBS','AI_REQUESTS')),
  maximum bigint CHECK(maximum BETWEEN 0 AND 9007199254740991),
  used bigint NOT NULL DEFAULT 0 CHECK(used BETWEEN 0 AND 9007199254740991),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,resource)
);
SELECT public.secure_tenant_table('public.quota_counters','SELECT, INSERT, UPDATE');

CREATE TABLE public.usage_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version=1),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  resource text NOT NULL,
  external_ref text NOT NULL CHECK (char_length(external_ref) BETWEEN 1 AND 160),
  delta bigint NOT NULL CHECK (delta<>0),
  used_after bigint NOT NULL CHECK (used_after>=0),
  FOREIGN KEY(tenant_id,resource) REFERENCES public.quota_counters(tenant_id,resource),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,external_ref)
);
CREATE INDEX quota_history ON public.usage_entries(tenant_id,resource,created_at,id);
SELECT public.secure_tenant_table('public.usage_entries','SELECT, INSERT');

-- Несколько клонированных ссылок на один объект используют одну квоту.
CREATE TABLE public.quota_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  object_key text NOT NULL,
  size_bytes integer NOT NULL CHECK(size_bytes>0),
  refs bigint NOT NULL CHECK(refs>=0),
  FOREIGN KEY(tenant_id,object_key) REFERENCES public.attachment_objects(tenant_id,object_key),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,object_key)
);
SELECT public.secure_tenant_table('public.quota_files','SELECT, INSERT, UPDATE');

-- Заблокировать запись до завершения исходного подсчёта и установки триггеров.
LOCK TABLE public.users,public.memberships,public.attachments,public.jobs IN SHARE ROW EXCLUSIVE MODE;
UPDATE public.users u SET rule_service=true,password_hash='!'
WHERE NOT u.rule_service AND u.email_verified_at IS NULL
  AND EXISTS(SELECT FROM public.rule_agents a WHERE a.user_id=u.id);
INSERT INTO public.quota_files(tenant_id,object_key,size_bytes,refs)
 SELECT tenant_id,object_key,max(size_bytes),count(*) FROM public.attachments
 WHERE kind='FILE' AND deleted_at IS NULL AND state<>'REJECTED' GROUP BY tenant_id,object_key;
INSERT INTO public.quota_counters(tenant_id,resource,used)
 SELECT m.tenant_id,'ACTIVE_USERS',count(*) FROM public.memberships m
 JOIN public.users u ON u.id=m.user_id
 WHERE m.state='ACTIVE' AND u.state='ACTIVE' AND NOT (u.form_service OR u.rule_service)
 GROUP BY m.tenant_id
 UNION ALL
 SELECT tenant_id,'JOBS',count(*) FROM public.jobs WHERE state IN ('QUEUED','RUNNING') GROUP BY tenant_id
 UNION ALL
 SELECT tenant_id,'STORAGE_BYTES',sum(size_bytes) FROM public.quota_files GROUP BY tenant_id;
INSERT INTO public.usage_entries(tenant_id,resource,external_ref,delta,used_after)
 SELECT tenant_id,resource,'initial:'||resource,used,used FROM public.quota_counters WHERE used>0;

CREATE FUNCTION public.module_enabled(org uuid,module_code text) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT org=public.current_tenant_id() AND coalesce(
   (SELECT module_code=ANY(modules) FROM public.tenant_features WHERE tenant_id=org), true)
$$;
REVOKE ALL ON FUNCTION public.module_enabled(uuid,text) FROM PUBLIC;

-- Сначала блокируется счётчик. Повтор с тем же external_ref может
-- подтвердить ранее исполненную операцию даже после понижения лимита.
CREATE FUNCTION public.change_quota(org uuid,kind text,amount bigint,operation_ref text)
RETURNS boolean LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  counter public.quota_counters%ROWTYPE;
  previous public.usage_entries%ROWTYPE;
BEGIN
  INSERT INTO public.quota_counters(tenant_id,resource) VALUES(org,kind)
    ON CONFLICT(tenant_id,resource) DO NOTHING;
  SELECT * INTO STRICT counter FROM public.quota_counters
    WHERE tenant_id=org AND resource=kind FOR UPDATE;
  INSERT INTO public.usage_entries(tenant_id,resource,external_ref,delta,used_after)
    VALUES(org,kind,operation_ref,amount,greatest(0,counter.used+amount))
    ON CONFLICT(tenant_id,external_ref) DO NOTHING;
  IF NOT FOUND THEN
    SELECT * INTO STRICT previous FROM public.usage_entries WHERE tenant_id=org AND external_ref=operation_ref;
    IF previous.resource<>kind OR previous.delta<>amount THEN
      RAISE EXCEPTION USING ERRCODE='KQ002',MESSAGE='KEY_REUSED';
    END IF;
    RETURN false;
  END IF;
  IF amount>0 AND counter.maximum IS NOT NULL AND counter.used+amount>counter.maximum THEN
    RAISE EXCEPTION USING ERRCODE='KQ001',MESSAGE='QUOTA_EXCEEDED';
  END IF;
  IF counter.used+amount<0 THEN
    RAISE EXCEPTION USING ERRCODE='KQ003',MESSAGE='QUOTA_UNDERFLOW';
  END IF;
  UPDATE public.quota_counters SET used=used+amount,version=version+1,updated_at=clock_timestamp()
   WHERE id=counter.id;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.change_quota(uuid,text,bigint,text) FROM PUBLIC;
DO $grant$
DECLARE app_role name := current_setting('kontur.migration_role');
BEGIN
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.change_quota(uuid,text,bigint,text), public.module_enabled(uuid,text) TO %I',app_role);
END $grant$;

CREATE FUNCTION public.apply_counted_quota() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  org uuid := coalesce(NEW.tenant_id,OLD.tenant_id);
  target uuid := coalesce(NEW.id,OLD.id);
  amount int;
  resource text;
BEGIN
  IF TG_TABLE_NAME='memberships' THEN
    IF NOT EXISTS(SELECT FROM public.users WHERE id=coalesce(NEW.user_id,OLD.user_id)
      AND state='ACTIVE' AND NOT(form_service OR rule_service)) THEN RETURN NULL; END IF;
    resource:='ACTIVE_USERS';
    amount:=coalesce((NEW.state='ACTIVE')::int,0)-coalesce((OLD.state='ACTIVE')::int,0);
  ELSE
    resource:='JOBS';
    amount:=coalesce((NEW.state IN ('QUEUED','RUNNING'))::int,0)
           -coalesce((OLD.state IN ('QUEUED','RUNNING'))::int,0);
  END IF;
  IF amount<>0 THEN
    PERFORM public.change_quota(org,resource,amount,resource||':'||target::text||':'||gen_random_uuid()::text);
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.apply_counted_quota() FROM PUBLIC;
CREATE TRIGGER quota_membership AFTER INSERT OR UPDATE OF state OR DELETE ON public.memberships
FOR EACH ROW EXECUTE FUNCTION public.apply_counted_quota();
CREATE TRIGGER quota_job AFTER INSERT OR UPDATE OF state OR DELETE ON public.jobs
FOR EACH ROW EXECUTE FUNCTION public.apply_counted_quota();

-- Глобальная блокировка пользователя действует во всех организациях.
-- Как и user_access_changed, функция видит лишь активные членства этой записи.
CREATE FUNCTION public.apply_user_quota() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
  org uuid;
  amount int := (NEW.state='ACTIVE' AND NOT(NEW.form_service OR NEW.rule_service))::int
               -(OLD.state='ACTIVE' AND NOT(OLD.form_service OR OLD.rule_service))::int;
BEGIN
  IF amount<>0 THEN
    FOR org IN SELECT tenant_id FROM public.memberships WHERE user_id=NEW.id AND state='ACTIVE' ORDER BY tenant_id LOOP
      PERFORM public.change_quota(org,'ACTIVE_USERS',amount,'account:'||NEW.id::text||':'||gen_random_uuid()::text);
    END LOOP;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.apply_user_quota() FROM PUBLIC;
CREATE TRIGGER user_quota_changed AFTER UPDATE OF state,form_service,rule_service ON public.users
FOR EACH ROW EXECUTE FUNCTION public.apply_user_quota();

CREATE FUNCTION public.apply_storage_quota() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE
  old_key text;
  new_key text;
  file public.quota_files%ROWTYPE;
BEGIN
  IF OLD.kind='FILE' AND OLD.deleted_at IS NULL AND OLD.state<>'REJECTED' THEN old_key:=OLD.object_key; END IF;
  IF NEW.kind='FILE' AND NEW.deleted_at IS NULL AND NEW.state<>'REJECTED' THEN new_key:=NEW.object_key; END IF;
  IF old_key IS NOT DISTINCT FROM new_key THEN RETURN NULL; END IF;
  IF old_key IS NOT NULL THEN
    UPDATE public.quota_files SET refs=refs-1,version=version+1,updated_at=clock_timestamp()
      WHERE tenant_id=OLD.tenant_id AND object_key=old_key RETURNING * INTO STRICT file;
    IF file.refs=0 THEN
      PERFORM public.change_quota(OLD.tenant_id,'STORAGE_BYTES',-file.size_bytes,
        'file:'||file.id::text||':'||file.version::text);
    END IF;
  END IF;
  IF new_key IS NOT NULL THEN
    INSERT INTO public.quota_files(tenant_id,object_key,size_bytes,refs)
      VALUES(NEW.tenant_id,new_key,NEW.size_bytes,1)
      ON CONFLICT(tenant_id,object_key) DO UPDATE SET refs=quota_files.refs+1,
        version=quota_files.version+1,updated_at=clock_timestamp() RETURNING * INTO file;
    IF file.size_bytes<>NEW.size_bytes THEN RAISE EXCEPTION USING ERRCODE='23514',MESSAGE='STORAGE_SIZE'; END IF;
    IF file.refs=1 THEN
      PERFORM public.change_quota(NEW.tenant_id,'STORAGE_BYTES',file.size_bytes,
        'file:'||file.id::text||':'||file.version::text);
    END IF;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.apply_storage_quota() FROM PUBLIC;
CREATE TRIGGER quota_storage AFTER INSERT OR UPDATE OF state,deleted_at,object_key OR DELETE ON public.attachments
FOR EACH ROW EXECUTE FUNCTION public.apply_storage_quota();

-- Отключённый модуль не должен накапливать новые события запуска
-- во время паузы. Успешные действия и уже созданные запуски сохраняются.
CREATE FUNCTION public.feature_enqueue() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF NOT public.module_enabled(NEW.tenant_id,TG_ARGV[0]) THEN RETURN NULL; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.feature_enqueue() FROM PUBLIC;
CREATE TRIGGER feature_automation BEFORE INSERT ON public.rule_runs
FOR EACH ROW EXECUTE FUNCTION public.feature_enqueue('AUTOMATION');
CREATE TRIGGER feature_completion BEFORE UPDATE OF completion_id ON public.issue_recurrences
FOR EACH ROW WHEN(NEW.completion_id IS NOT NULL AND OLD.completion_id IS NULL)
EXECUTE FUNCTION public.feature_enqueue('AUTOMATION');
CREATE TRIGGER feature_webhooks BEFORE INSERT ON public.deliveries
FOR EACH ROW WHEN(NEW.consumer='webhook-expand') EXECUTE FUNCTION public.feature_enqueue('INTEGRATIONS');
CREATE TRIGGER feature_channels BEFORE INSERT ON public.notifications
FOR EACH ROW WHEN(NEW.channel<>'IN_APP') EXECUTE FUNCTION public.feature_enqueue('CHANNELS');
