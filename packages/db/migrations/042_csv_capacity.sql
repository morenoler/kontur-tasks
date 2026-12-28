-- Q1-04 covers files with 10,000 simple rows. Interactive selections keep
-- their independent W5-01 limit of 1,000. Existing plans remain readable.
ALTER TABLE public.batch_rows
  DROP CONSTRAINT batch_rows_row_number_check,
  DROP CONSTRAINT batch_rows_execution_order_check,
  DROP CONSTRAINT batch_rows_check,
  ADD CONSTRAINT csv_row_number CHECK (row_number BETWEEN 1 AND 10000),
  ADD CONSTRAINT csv_execution_order CHECK (execution_order BETWEEN 1 AND 10000),
  ADD CONSTRAINT csv_parent_row CHECK (parent_row BETWEEN 1 AND 10000 AND parent_row <> row_number);

-- Account for results in the same commit as each imported record. Old workers
-- still update the row state, so use that change as the source of truth.
ALTER TABLE public.batch_plans
  ADD COLUMN import_total integer NOT NULL DEFAULT 0,
  ADD COLUMN import_pending integer NOT NULL DEFAULT 0,
  ADD COLUMN import_failed integer NOT NULL DEFAULT 0,
  ADD COLUMN import_success integer NOT NULL DEFAULT 0;

UPDATE public.batch_plans p SET
  import_total=r.total, import_pending=r.pending, import_failed=r.failed, import_success=r.ok
FROM (
  SELECT tenant_id,plan_id,count(*) AS total,count(*) FILTER (WHERE state='PENDING') AS pending,
         count(*) FILTER (WHERE state IN ('FAILED','SKIPPED')) AS failed,
         count(*) FILTER (WHERE state='SUCCEEDED') AS ok
  FROM public.batch_rows GROUP BY tenant_id,plan_id
) r
WHERE p.tenant_id=r.tenant_id AND p.id=r.plan_id AND p.operation='IMPORT';

CREATE FUNCTION public.count_import_rows() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
  UPDATE public.batch_plans p SET
    import_total=p.import_total+delta.total, import_pending=p.import_pending+delta.pending,
    import_failed=p.import_failed+delta.failed, import_success=p.import_success+delta.ok
  FROM (
    SELECT tenant_id,plan_id,sum(sign) AS total,
           coalesce(sum(sign) FILTER (WHERE state='PENDING'),0) AS pending,
           coalesce(sum(sign) FILTER (WHERE state IN ('SKIPPED','FAILED')),0) AS failed,
           coalesce(sum(sign) FILTER (WHERE state='SUCCEEDED'),0) AS ok
    FROM (
      SELECT tenant_id,plan_id,state,1 AS sign FROM incoming
      UNION ALL
      SELECT tenant_id,plan_id,state,-1 AS sign FROM outgoing
    ) change GROUP BY tenant_id,plan_id
  ) delta WHERE p.tenant_id=delta.tenant_id AND p.id=delta.plan_id AND p.operation='IMPORT'
      AND (delta.total<>0 OR delta.pending<>0 OR delta.failed<>0 OR delta.ok<>0);
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.count_import_rows() FROM PUBLIC;
CREATE TRIGGER import_row_update AFTER UPDATE ON public.batch_rows
  REFERENCING OLD TABLE AS outgoing NEW TABLE AS incoming
  FOR EACH STATEMENT EXECUTE FUNCTION public.count_import_rows();

CREATE FUNCTION public.start_import_rows() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog AS $$
BEGIN
  UPDATE public.batch_plans p SET
    import_total=p.import_total+r.total, import_pending=p.import_pending+r.pending,
    import_failed=p.import_failed+r.failed, import_success=p.import_success+r.ok
  FROM (
    SELECT tenant_id,plan_id,count(*) AS total,count(*) FILTER (WHERE state='PENDING') AS pending,
           count(*) FILTER (WHERE state IN ('FAILED','SKIPPED')) AS failed,
           count(*) FILTER (WHERE state='SUCCEEDED') AS ok
    FROM incoming GROUP BY tenant_id,plan_id
  ) r WHERE p.tenant_id=r.tenant_id AND p.id=r.plan_id AND p.operation='IMPORT';
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.start_import_rows() FROM PUBLIC;
CREATE TRIGGER import_row_insert AFTER INSERT ON public.batch_rows
  REFERENCING NEW TABLE AS incoming
  FOR EACH STATEMENT EXECUTE FUNCTION public.start_import_rows();
