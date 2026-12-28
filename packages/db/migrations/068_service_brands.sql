-- Права профиля задаются роли проекта или конкретному агенту.
-- У существующих правил сохраняется субъект user_id.
ALTER TABLE public.profile_field_grants
 ALTER COLUMN user_id DROP NOT NULL,
 ADD COLUMN role text CHECK(role IN ('agent','project_admin')),
 ADD CONSTRAINT profile_grant_subject CHECK(num_nonnulls(role,user_id)=1),
 ADD CONSTRAINT profile_grant_history CHECK(field<>'requests' OR NOT can_write),
 ADD CONSTRAINT profile_role_unique UNIQUE(tenant_id,brand_id,role,field);

-- Версия прав меняется независимо от версии темы, каталога и маршрутов.
ALTER TABLE public.service_brands
 ADD COLUMN profile_role_version bigint NOT NULL DEFAULT 1 CHECK(profile_role_version>0);

CREATE INDEX brand_service_matches ON public.brand_routes(
 tenant_id,brand_id,lower(service_name COLLATE pg_catalog."pg_c_utf8"),position
) WHERE service_name IS NOT NULL;
