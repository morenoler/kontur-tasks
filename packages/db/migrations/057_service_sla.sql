-- Очередь содержит только определение. Принадлежность проверяется по текущим правам,
-- полям задачи и рабочему времени календаря при каждом чтении.
CREATE TABLE public.service_queues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  parent_id uuid CHECK(parent_id<>id),
  position integer NOT NULL CHECK(position>=0),
  name text NOT NULL CHECK(char_length(btrim(name)) BETWEEN 1 AND 160),
  jql text NOT NULL CHECK(char_length(jql)<=8192),
  columns text[] NOT NULL CHECK(cardinality(columns) BETWEEN 1 AND 10),
  sla jsonb CHECK(jsonb_typeof(sla)='object'),
  deleted_at timestamptz,
  is_default boolean NOT NULL DEFAULT false,
  CHECK(NOT is_default OR (parent_id IS NULL AND sla IS NULL AND jql='' AND deleted_at IS NULL)),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id),
  FOREIGN KEY(tenant_id,project_id,parent_id) REFERENCES public.service_queues(tenant_id,project_id,id)
);
CREATE UNIQUE INDEX service_queue_default ON public.service_queues(tenant_id,project_id) WHERE is_default;
CREATE UNIQUE INDEX service_queue_name ON public.service_queues(tenant_id,project_id,lower(name)) WHERE deleted_at IS NULL;
CREATE INDEX service_queue_order ON public.service_queues(tenant_id,project_id,position,id) WHERE deleted_at IS NULL;
INSERT INTO public.service_queues(tenant_id,project_id,is_default,position,name,jql,columns)
  SELECT tenant_id,id,true,0,'Все обращения','',ARRAY['key','summary','priority','status','assignee','FIRST_RESPONSE','RESOLUTION']
  FROM public.projects WHERE kind='SERVICE';
SELECT public.secure_tenant_table('public.service_queues','SELECT, INSERT, UPDATE');

CREATE FUNCTION public.create_service_queue() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  INSERT INTO public.service_queues(tenant_id,project_id,is_default,position,name,jql,columns)
    VALUES(NEW.tenant_id,NEW.id,true,0,'Все обращения','',ARRAY['key','summary','priority','status','assignee','FIRST_RESPONSE','RESOLUTION']);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.create_service_queue() FROM PUBLIC;
CREATE TRIGGER service_queue_on_create AFTER INSERT ON public.projects
  FOR EACH ROW WHEN(NEW.kind='SERVICE') EXECUTE FUNCTION public.create_service_queue();

-- При публикации создаётся набор календарей и правил одной версии. Их нельзя
-- изменять задним числом. Прежняя редакция остаётся доступной для расчёта.
CREATE TABLE public.service_calendars (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  code text NOT NULL CHECK(code ~ '^[A-Z][A-Z0-9_]{0,31}$'),
  definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object' AND definition->>'code'=code),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,project_id,version,id), UNIQUE(tenant_id,project_id,version,code),
  FOREIGN KEY(tenant_id,project_id) REFERENCES public.projects(tenant_id,id)
);
SELECT public.secure_tenant_table('public.service_calendars','SELECT, INSERT');

CREATE TABLE public.sla_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  calendar_id uuid NOT NULL,
  metric text NOT NULL CHECK(metric IN ('FIRST_RESPONSE','RESOLUTION')),
  priority integer NOT NULL CHECK(priority>0),
  target_seconds integer NOT NULL CHECK(target_seconds>0),
  definition jsonb NOT NULL CHECK(jsonb_typeof(definition)='object'
    AND definition->>'metric'=metric AND (definition->>'target_seconds')::integer=target_seconds
    AND (definition->>'priority')::integer=priority),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,project_id,metric,target_seconds,id),
  UNIQUE(tenant_id,project_id,version,metric,priority),
  FOREIGN KEY(tenant_id,project_id,version,calendar_id) REFERENCES public.service_calendars(tenant_id,project_id,version,id)
);
SELECT public.secure_tenant_table('public.sla_policies','SELECT, INSERT');

CREATE TABLE public.sla_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  project_id uuid NOT NULL,
  request_id uuid NOT NULL,
  metric text NOT NULL CHECK(metric IN ('FIRST_RESPONSE','RESOLUTION')),
  policy_id uuid NOT NULL,
  cycle_no integer NOT NULL CHECK(cycle_no>0),
  state text NOT NULL CHECK(state IN ('RUNNING','PAUSED','COMPLETED')),
  target_seconds integer NOT NULL CHECK(target_seconds>0),
  elapsed_seconds bigint NOT NULL DEFAULT 0 CHECK(elapsed_seconds>=0),
  started_at timestamptz NOT NULL,
  due_at timestamptz CHECK(due_at>=started_at),
  breached_at timestamptz CHECK(breached_at IS NULL OR (breached_at>due_at AND due_at IS NOT NULL)),
  finished_at timestamptz CHECK(finished_at>=started_at),
  next_check_at timestamptz CHECK(next_check_at>due_at),
  CHECK((state='COMPLETED')=(finished_at IS NOT NULL)),
  CHECK((state='RUNNING' AND breached_at IS NULL)=(next_check_at IS NOT NULL)),
  CHECK(state<>'RUNNING' OR due_at IS NOT NULL),
  CHECK((breached_at IS NOT NULL)=(elapsed_seconds>target_seconds)),
  CHECK(finished_at>=breached_at),
  UNIQUE(tenant_id,id), UNIQUE(tenant_id,request_id,metric,cycle_no),
  FOREIGN KEY(tenant_id,project_id,request_id) REFERENCES public.service_requests(tenant_id,project_id,id),
  FOREIGN KEY(tenant_id,project_id,metric,target_seconds,policy_id) REFERENCES public.sla_policies(tenant_id,project_id,metric,target_seconds,id)
);
CREATE UNIQUE INDEX sla_open_cycle ON public.sla_cycles(tenant_id,request_id,metric) WHERE finished_at IS NULL;
CREATE INDEX sla_due ON public.sla_cycles(tenant_id,next_check_at,id) WHERE next_check_at IS NOT NULL;
SELECT public.secure_tenant_table('public.sla_cycles','SELECT, INSERT, UPDATE');

CREATE TABLE public.sla_intervals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK(version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  cycle_id uuid NOT NULL,
  started_at timestamptz NOT NULL,
  ended_at timestamptz CHECK(ended_at>=started_at),
  UNIQUE(tenant_id,id),
  FOREIGN KEY(tenant_id,cycle_id) REFERENCES public.sla_cycles(tenant_id,id)
);
CREATE UNIQUE INDEX sla_active_interval ON public.sla_intervals(tenant_id,cycle_id) WHERE ended_at IS NULL;
CREATE INDEX sla_interval_history ON public.sla_intervals(tenant_id,cycle_id,started_at,id);
SELECT public.secure_tenant_table('public.sla_intervals','SELECT, INSERT, UPDATE');

-- Завершённый результат и закрытые отрезки неизменяемы даже при прямой записи
-- от прикладной роли. Блокировка цикла сериализует обновления его отрезков.
CREATE FUNCTION public.guard_sla_interval() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE
  started timestamptz;
BEGIN
  IF TG_OP='UPDATE' AND (OLD.ended_at IS NOT NULL OR NEW.ended_at IS NULL OR
      (OLD.id,OLD.tenant_id,OLD.cycle_id,OLD.started_at) IS DISTINCT FROM
      (NEW.id,NEW.tenant_id,NEW.cycle_id,NEW.started_at)) THEN
    RAISE EXCEPTION 'immutable interval' USING ERRCODE='23514';
  END IF;
  SELECT c.started_at INTO started FROM public.sla_cycles c
    WHERE c.tenant_id=NEW.tenant_id AND c.id=NEW.cycle_id AND c.finished_at IS NULL FOR UPDATE;
  IF NOT FOUND OR NEW.started_at<started OR EXISTS (
    SELECT FROM public.sla_intervals i WHERE i.tenant_id=NEW.tenant_id AND i.cycle_id=NEW.cycle_id
      AND i.id<>NEW.id AND tstzrange(i.started_at,i.ended_at,'[)') && tstzrange(NEW.started_at,NEW.ended_at,'[)')
  ) THEN RAISE EXCEPTION 'invalid interval' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_sla_interval() FROM PUBLIC;
CREATE TRIGGER sla_interval_history_guard BEFORE INSERT OR UPDATE ON public.sla_intervals
  FOR EACH ROW EXECUTE FUNCTION public.guard_sla_interval();

CREATE FUNCTION public.guard_sla_cycle() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.finished_at IS NOT NULL OR
    (OLD.id,OLD.tenant_id,OLD.request_id,OLD.project_id,OLD.metric,OLD.cycle_no,OLD.policy_id,OLD.started_at) IS DISTINCT FROM
    (NEW.id,NEW.tenant_id,NEW.request_id,NEW.project_id,NEW.metric,NEW.cycle_no,NEW.policy_id,NEW.started_at) OR
    (OLD.breached_at IS NOT NULL AND NEW.breached_at IS DISTINCT FROM OLD.breached_at) OR
    (NEW.state='RUNNING') IS DISTINCT FROM EXISTS (
      SELECT FROM public.sla_intervals i WHERE i.tenant_id=NEW.tenant_id AND i.cycle_id=NEW.id AND i.ended_at IS NULL
    ) THEN RAISE EXCEPTION 'invalid cycle' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_sla_cycle() FROM PUBLIC;
CREATE TRIGGER sla_cycle_history_guard BEFORE UPDATE ON public.sla_cycles
  FOR EACH ROW EXECUTE FUNCTION public.guard_sla_cycle();
