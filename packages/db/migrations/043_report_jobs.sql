-- Keep only identities of immutable, authorized history rows until the
-- worker consumes them. Existing inline calculations have no pending input.
ALTER TABLE public.jobs DROP CONSTRAINT jobs_kind_check,
  ADD CONSTRAINT jobs_kind_check CHECK(kind IN ('WORKFLOW','EXPORT','BATCH','REPORT'));
ALTER TABLE public.report_runs ADD COLUMN event_ids uuid[];
