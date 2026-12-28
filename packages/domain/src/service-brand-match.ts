import { sql, type RawBuilder } from 'kysely'

// Предпросмотр администратора и каталог клиента используют одно и то же
// сопоставление. Пустое имя означает резервный маршрут в конце списка.
export function firstBrandRoute(
  tenant: RawBuilder<unknown>,
  brand: RawBuilder<unknown>,
  service: RawBuilder<unknown>,
) {
  return sql`select br.project_id,br.service_name is null as fallback
  from public.brand_routes br
  join public.projects destination on destination.tenant_id=br.tenant_id and destination.id=br.project_id
  where br.tenant_id=${tenant} and br.brand_id=${brand}
    and destination.archived_at is null and destination.kind='SERVICE'
    and (br.service_name is null or
     lower(br.service_name collate pg_catalog."pg_c_utf8")=lower(${service} collate pg_catalog."pg_c_utf8"))
  order by br.position limit 1`
}
