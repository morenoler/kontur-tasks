-- A global deactivation must not silently remove the last usable owner from a tenant.
CREATE FUNCTION public.user_access_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  item record;
BEGIN
  FOR item IN
    SELECT tenant_id, role FROM public.memberships
    WHERE user_id = NEW.id AND state = 'ACTIVE' ORDER BY tenant_id
  LOOP
    UPDATE public.tenants SET access_revision = access_revision + 1 WHERE id = item.tenant_id;
    IF item.role = 'owner' AND NEW.state = 'DISABLED' AND NOT EXISTS (
      SELECT FROM public.memberships m JOIN public.users u ON u.id = m.user_id
      WHERE m.tenant_id = item.tenant_id AND m.role = 'owner' AND m.state = 'ACTIVE' AND u.state = 'ACTIVE'
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '23514', MESSAGE = 'LAST_OWNER', CONSTRAINT = 'memberships_last_owner';
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.user_access_changed() FROM PUBLIC;
CREATE TRIGGER user_access_changed AFTER UPDATE OF state ON public.users
FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION public.user_access_changed();
