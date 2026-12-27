-- The home project owns administration and navigation. Exactly one source
-- determines the issue set, independently of this placement.
ALTER TABLE public.boards
  DROP CONSTRAINT boards_tenant_id_project_id_key,
  ALTER COLUMN project_id DROP NOT NULL,
  ADD COLUMN home_project_id uuid,
  ADD COLUMN is_primary boolean NOT NULL DEFAULT false,
  ADD COLUMN follows_workflow boolean NOT NULL DEFAULT true,
  ADD COLUMN parallel_sprints boolean NOT NULL DEFAULT false,
  ADD COLUMN estimate_unit text NOT NULL DEFAULT 'POINTS'
    CHECK (estimate_unit IN ('POINTS','SECONDS','COUNT'));
UPDATE public.boards SET home_project_id=project_id,is_primary=true,
  project_id=CASE WHEN filter_id IS NULL THEN project_id END;
ALTER TABLE public.boards
  ALTER COLUMN home_project_id SET NOT NULL,
  ADD FOREIGN KEY (tenant_id,home_project_id) REFERENCES public.projects(tenant_id,id),
  ADD CHECK (num_nonnulls(project_id,filter_id)=1),
  ADD CHECK (project_id IS NULL OR project_id=home_project_id),
  ADD CHECK (kind='SCRUM' OR NOT parallel_sprints);
CREATE UNIQUE INDEX primary_project_board ON public.boards (tenant_id,home_project_id) WHERE is_primary;
CREATE INDEX project_boards ON public.boards (tenant_id,home_project_id,id);

ALTER TABLE public.board_columns
  DROP CONSTRAINT board_columns_tenant_id_board_id_position_key,
  ADD UNIQUE(tenant_id,board_id,position) DEFERRABLE INITIALLY DEFERRED,
  ADD COLUMN wip_min integer CHECK(wip_min>=0),
  ADD COLUMN wip_max integer CHECK(wip_max>=0),
  ADD COLUMN include_subtasks boolean NOT NULL DEFAULT true,
  ADD CHECK (wip_min<=wip_max);

CREATE TABLE public.board_quick_filters (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  version bigint NOT NULL DEFAULT 1 CHECK (version>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  board_id uuid NOT NULL,
  name text NOT NULL CHECK(length(btrim(name)) BETWEEN 1 AND 120),
  query text NOT NULL CHECK(length(btrim(query)) BETWEEN 1 AND 8192),
  position integer NOT NULL CHECK(position>=0),
  FOREIGN KEY (tenant_id,board_id) REFERENCES public.boards(tenant_id,id),
  UNIQUE (tenant_id,board_id,position) DEFERRABLE INITIALLY DEFERRED,
  UNIQUE (tenant_id,id)
);
SELECT public.secure_tenant_table('public.board_quick_filters');

-- A hidden column cannot remove a status from a workflow or a dictionary.
-- Legacy versions predate graph snapshots, so read their initial state and arcs.
CREATE VIEW public.project_statuses WITH (security_invoker=true) AS
 SELECT DISTINCT b.tenant_id,b.project_id,reachable.status_id
 FROM public.scheme_bindings b
 JOIN public.workflow_versions w ON w.tenant_id=b.tenant_id AND w.id=b.workflow_version_id
 JOIN public.scheme_versions v ON v.tenant_id=b.tenant_id AND v.id=b.scheme_version_id
 CROSS JOIN LATERAL (
   SELECT w.initial_status_id AS status_id
   UNION ALL
   SELECT (node.item->>'status_id')::uuid FROM jsonb_array_elements(v.graph->'states') AS node(item)
   UNION ALL
   SELECT ends.id FROM public.transitions tr
     CROSS JOIN LATERAL (VALUES (tr.from_status_id),(tr.to_status_id)) AS ends(id)
     WHERE v.graph IS NULL AND tr.tenant_id=b.tenant_id AND tr.workflow_version_id=w.id
 ) reachable WHERE b.active AND w.state='PUBLISHED';

DO $grant$
DECLARE app_role name:=current_setting('kontur.migration_role');
BEGIN
 EXECUTE format('GRANT DELETE ON public.board_columns TO %I',app_role);
 EXECUTE format('GRANT SELECT ON public.project_statuses TO %I',app_role);
END $grant$;
