-- Keep the data-record number for reports. The queue processes CSV parents
-- before children even when a child appeared earlier in the source file.
ALTER TABLE public.batch_rows
 ADD COLUMN execution_order integer CHECK(execution_order BETWEEN 1 AND 1000),
 ADD COLUMN parent_row integer CHECK(parent_row BETWEEN 1 AND 1000 AND parent_row<>row_number),
 ADD COLUMN result_version bigint CHECK(result_version>0),
 ADD FOREIGN KEY (tenant_id,plan_id,parent_row) REFERENCES public.batch_rows(tenant_id,plan_id,row_number)
   DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX batch_dependency_queue ON public.batch_rows(tenant_id,plan_id,execution_order,row_number)
  WHERE state='PENDING' AND root;
