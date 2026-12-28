import { readFile, writeFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { sql } from 'kysely'
import { readCatalog } from '../../packages/db/src/catalog.js'
import type { Db } from '../../packages/db/src/index.js'
import { temporaryDatabase } from '../../tests/fixtures/database.js'

// A new table must have a home in the operator's reference. Columns and keys
// always come from PostgreSQL after applying the complete migration history.
const areas: Record<string, string> = {
  'Организации и вход':
    'tenants tenant_features organization_policies organization_grants memberships users sessions auth_tokens login_attempts invitations oidc_attempts oidc_links profile_commands profile_field_grants groups group_members directory_tokens scim_groups scim_users personal_tokens',
  'Права и проекты':
    'projects project_members project_roles grants permission_schemes role_bindings security_levels security_level_members teams team_members',
  'Поля и процессы':
    'components custom_fields field_contexts field_options issue_types priorities resolutions scheme_bindings scheme_versions schemes screen_fields statuses transitions workflows workflow_drafts workflow_migration_items workflow_versions',
  'Задачи и обсуждения':
    'issues issue_keys issue_changes issue_components issue_field_values issue_labels issue_links issue_purges issue_recurrences issue_releases issue_votes issue_watchers purged_transitions comment_drafts comments worklogs',
  'Формы и файлы':
    'forms form_policy form_revisions form_routes form_submissions form_windows attachments attachment_holds attachment_objects',
  'Доски и выпуски':
    'boards board_column_statuses board_columns board_quick_filters board_ranks sprints sprint_events sprint_memberships releases release_snapshots release_note_previews release_templates',
  'Поиск и отчётность':
    'filters filter_digests filter_grants filter_subscriptions favorites recent_items saved_views dashboards dashboard_grants dashboard_widgets report_run_items report_runs',
  'Планирование и цели':
    'plans plan_allocations plan_capacities plan_changes plan_projects plan_release_members plan_releases plan_scenarios plan_snapshot_items plan_snapshots plan_sources goals goal_links goal_notices goal_subscriptions goal_updates',
  'Портфель и обязательства':
    'portfolio_initiatives portfolio_parents portfolio_programs portfolio_work program_increments increment_baselines team_commitments commitment_answers',
  'Правила и задания':
    'rules rule_agents rule_occurrences rule_projects rule_runs rule_steps rule_targets rule_versions jobs job_projects batch_plans batch_rows export_items import_mappings import_origins sheet_previews',
  'Подключения и разработка':
    'connections connection_secrets external_issue_links external_mappings inbound_events integration_attempts integration_dispatches dev_deliveries dev_issue_links dev_object_edges dev_objects dev_references chat_proposals extension_installs webhook_candidates webhook_subscriptions sandbox_transfers',
  'Портал и клиенты':
    'portals portal_notices portal_uploads brand_routes service_brands service_channels channel_messages channel_threads customer_org_members customer_orgs customer_profiles',
  'Обращения и обслуживание':
    'service_queues service_requests service_calendars request_types request_events request_forms request_participants request_ratings approval_rules approval_voters approvals sla_cycles sla_intervals sla_policies',
  'База знаний и диалоги':
    'knowledge_articles article_opens article_ratings article_revisions article_shares service_dialogues service_dialogue_turns ai_dialog_charges',
  'Каталог активов':
    'assets asset_attributes asset_history asset_import_sources asset_links asset_loans asset_schemas asset_source_keys asset_types asset_unique_values issue_assets',
  'Эксплуатация и инциденты':
    'services service_dependencies service_alerts alert_connections alert_groups escalation_policies on_call_shifts incident_actions incident_details incident_escalations incident_publications incident_requests incident_updates change_rounds change_voters change_windows problem_details problem_incidents',
  'Идеи и обратная связь':
    'discovery_grants discovery_settings ideas idea_deliveries idea_events idea_links idea_signals idea_types idea_views idea_votes feedback_items feedback_readers feedback_revisions feedback_signals feedback_sources signal_excerpts',
  Помощник: 'ai_settings ai_projects ai_sessions ai_targets ai_approvals ai_proposals ai_usage',
  'События и доставка':
    'audit_log lifecycle_events outbox_events processed_events event_journal deliveries notifications provider_deliveries push_subscriptions',
  'Служебные данные':
    'schema_migrations idempotency_records quota_counters quota_files rate_limits rate_windows usage_entries',
}

type Table = {
  name: string
  rls: boolean
  forced: boolean
  indexes: number
  columns: { name: string; type: string; nullable: boolean }[]
  keys: { definition: string; reference: string | null }[]
}

async function describe(db: Db) {
  const result = await sql<Table>`
    SELECT t.relname AS name, t.relrowsecurity AS rls, t.relforcerowsecurity AS forced,
      (SELECT count(*)::integer FROM pg_index i WHERE i.indrelid=t.oid AND i.indisvalid) AS indexes,
      (SELECT jsonb_agg(jsonb_build_object(
           'name', a.attname, 'type', format_type(a.atttypid, a.atttypmod), 'nullable', NOT a.attnotnull
         ) ORDER BY a.attnum)
       FROM pg_attribute a WHERE a.attrelid=t.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
          'definition', pg_get_constraintdef(k.oid), 'reference', r.relname
        ) ORDER BY k.contype DESC, k.conname COLLATE "C")
       FROM pg_constraint k LEFT JOIN pg_class r ON r.oid=k.confrelid
       WHERE k.conrelid=t.oid AND k.contype IN ('p','u','f','x')), '[]'::jsonb) AS keys
    FROM pg_class t WHERE t.relnamespace='public'::regnamespace AND t.relkind IN ('r','p')
    ORDER BY t.relname COLLATE "C"
  `.execute(db)
  return result.rows
}

function render(tables: Table[], last: string) {
  const byName = new Map(tables.map((row) => [row.name, row]))
  const quote = (value: string) => '\u0060' + value + '\u0060'
  const isolation = tables.filter((row) => row.rls && row.forced)
  const lines = [
    '# Справочник таблиц PostgreSQL',
    '',
    `Схема ${quote('public')} после [${last}](../packages/db/migrations/${last}). Всего таблиц — ${tables.length}. Принудительная построчная изоляция включена у ${isolation.length}. Действующих индексов — ${tables.reduce((n, t) => n + t.indexes, 0)}.`,
    '',
    `Знак ${quote('?')} после типа означает допустимый ${quote('NULL')}. Для каждой таблицы перечислены столбцы, первичные и внешние ключи, ограничения уникальности и исключения. Определения частичных индексов, триггеров и проверок значений находятся в [миграциях](../packages/db/migrations).`,
    '',
    `Файл создаёт ${quote('pnpm docs:schema')} в отдельной временной базе из тестового профиля. Сверка без изменения файла выполняется командой ${quote('pnpm docs:schema --check')}.`,
    '',
    ...Object.keys(areas).map((name) => `- [${name}](#${name.toLowerCase().replaceAll(' ', '-')})`),
    '',
  ]
  for (const [area, names] of Object.entries(areas)) {
    lines.push('## ' + area, '')
    for (const name of names.split(' ')) {
      const table = byName.get(name)
      if (!table) throw new Error('Missing or duplicate table in docs:schema: ' + name)
      byName.delete(name)
      if (table.columns.some((c) => c.name === 'tenant_id') && !(table.rls && table.forced))
        throw new Error('Tenant data without forced RLS in ' + name)
      lines.push(
        '### ' + name,
        '',
        `RLS ${table.forced && table.rls ? 'принудительная' : table.rls ? 'включена' : 'отключена'}. Индексов — ${table.indexes}.`,
        '',
        table.columns.map((c) => quote(c.name + ' ' + c.type + (c.nullable ? '?' : ''))).join(', '),
        '',
      )
      for (const k of table.keys) {
        const ref = k.reference ? ` · [${k.reference}](#${k.reference})` : ''
        lines.push('- ' + quote(k.definition) + ref)
      }
      if (table.keys.length) lines.push('')
    }
  }
  if (byName.size) throw new Error('Add tables to docs:schema: ' + [...byName.keys()].join(', '))
  return lines.join('\n')
}

const { values } = parseArgs({ options: { check: { type: 'boolean' } } })
const file = 'docs/schema.md'
const fixture = await temporaryDatabase()
try {
  const tables = await describe(fixture.db)
  const last = (await readCatalog()).at(-1)!.name
  const document = render(tables, last)
  if (values.check) {
    if ((await readFile(file, 'utf8')).replaceAll('\r\n', '\n') !== document)
      throw new Error('Schema reference out of date. Run pnpm docs:schema.')
  } else await writeFile(file, document)
  console.log(`${file} · ${tables.length} tables · ${last}`)
} finally {
  await fixture.close()
}
