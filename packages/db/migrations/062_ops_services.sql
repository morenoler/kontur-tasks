-- S2-01. Каждая вершина принадлежит одному проекту. Направленное ребро
-- означает, что исходный сервис использует сервис dependency_id.
CREATE TABLE public.services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  team_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  name text COLLATE pg_catalog."pg_c_utf8" NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 160),
  criticality text NOT NULL CHECK(criticality IN ('LOW','MEDIUM','HIGH','CRITICAL')),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,team_id) REFERENCES public.teams(tenant_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE UNIQUE INDEX ops_service_name ON public.services(tenant_id,project_id,lower(name));
CREATE INDEX ops_service_team ON public.services(tenant_id,team_id,project_id);
SELECT public.secure_tenant_table('public.services','SELECT, INSERT, UPDATE');

CREATE TABLE public.service_dependencies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  service_id uuid NOT NULL,
  dependency_id uuid NOT NULL CHECK(dependency_id<>service_id),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,service_id,dependency_id),
  FOREIGN KEY(tenant_id,service_id) REFERENCES public.services(tenant_id,id),
  FOREIGN KEY(tenant_id,dependency_id) REFERENCES public.services(tenant_id,id)
);
CREATE INDEX ops_reverse_dependencies ON public.service_dependencies(tenant_id,dependency_id,service_id);
SELECT public.secure_tenant_table('public.service_dependencies','SELECT, INSERT, DELETE');

-- S2-03. Политика ссылается на свою версию сервиса. Уже начатый вызов
-- сохраняет прежних адресатов и сроки даже при смене ответственного.
CREATE TABLE public.escalation_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  service_id uuid NOT NULL,
  team_id uuid NOT NULL,
  owner_id uuid NOT NULL,
  backup_id uuid NOT NULL,
  backup_after_seconds integer NOT NULL DEFAULT 300 CHECK(backup_after_seconds>0),
  owner_after_seconds integer NOT NULL DEFAULT 600 CHECK(owner_after_seconds>backup_after_seconds),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,service_id,version),
  FOREIGN KEY(tenant_id,service_id) REFERENCES public.services(tenant_id,id),
  FOREIGN KEY(tenant_id,team_id) REFERENCES public.teams(tenant_id,id),
  FOREIGN KEY(tenant_id,owner_id) REFERENCES public.memberships(tenant_id,user_id),
  FOREIGN KEY(tenant_id,backup_id) REFERENCES public.memberships(tenant_id,user_id)
);
SELECT public.secure_tenant_table('public.escalation_policies','SELECT, INSERT');

CREATE TABLE public.on_call_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  team_id uuid NOT NULL,
  user_id uuid NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL CHECK(end_at>start_at),
  time_zone text NOT NULL CHECK(char_length(time_zone) BETWEEN 1 AND 160),
  override boolean NOT NULL,
  deleted_at timestamptz,
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,team_id) REFERENCES public.teams(tenant_id,id),
  FOREIGN KEY(tenant_id,user_id) REFERENCES public.memberships(tenant_id,user_id)
);
CREATE INDEX ops_shifts_by_team ON public.on_call_shifts(tenant_id,team_id,start_at,id) WHERE deleted_at IS NULL;
CREATE INDEX ops_shift_lookup ON public.on_call_shifts(tenant_id,team_id,override DESC,start_at DESC,id)
  INCLUDE(end_at,user_id) WHERE deleted_at IS NULL;
SELECT public.secure_tenant_table('public.on_call_shifts','SELECT, INSERT, UPDATE');

-- Сериализация замен на строке команды сохраняет полуоткрытую границу:
-- замена с началом точно в момент окончания предыдущей допустима.
CREATE FUNCTION public.guard_shift_override() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $fn$
BEGIN
  IF NEW.override AND NEW.deleted_at IS NULL THEN
    PERFORM FROM public.teams WHERE tenant_id=NEW.tenant_id AND id=NEW.team_id FOR UPDATE;
    IF EXISTS(
      SELECT FROM public.on_call_shifts s
      WHERE s.tenant_id=NEW.tenant_id AND s.team_id=NEW.team_id AND s.id<>NEW.id
        AND s.override AND s.deleted_at IS NULL AND s.start_at<NEW.end_at AND s.end_at>NEW.start_at
    ) THEN RAISE EXCEPTION 'overlapping on-call overrides' USING ERRCODE='23P01'; END IF;
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_shift_override() FROM PUBLIC;
CREATE TRIGGER ops_guard_override BEFORE INSERT OR UPDATE ON public.on_call_shifts
  FOR EACH ROW EXECUTE FUNCTION public.guard_shift_override();
