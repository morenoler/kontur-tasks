import { sql } from 'kysely'

// Добавляется к общей проверке issueVisible в списке, счётчиках и потоке SSE.
// Снятие права ответа немедленно убирает ранее отправленные вызовы из выдачи.
export function incidentNoticeVisible() {
  return sql<boolean>`(n.kind<>'INCIDENT' or (
    public.module_enabled(n.tenant_id,'SERVICE') and exists (
      select from public.issues alert_issue
        join public.project_access responder on responder.tenant_id=alert_issue.tenant_id
          and responder.project_id=alert_issue.project_id
      where alert_issue.tenant_id=n.tenant_id and alert_issue.id=n.issue_id
        and responder.user_id=n.user_id and responder.role<>'guest'
        and 'incident.respond'=any(responder.allows)
        and not ('incident.respond'=any(responder.denies)))))`
}
