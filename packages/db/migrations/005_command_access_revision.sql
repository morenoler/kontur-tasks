-- Fail closed for historical replies with an unknown revision until the key expires.
ALTER TABLE public.idempotency_records
  ADD COLUMN access_revision bigint CHECK (access_revision > 0);
