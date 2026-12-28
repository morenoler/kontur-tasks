# Справочник таблиц PostgreSQL

Схема `public` после [075_portal_dialogues.sql](../packages/db/migrations/075_portal_dialogues.sql). Всего таблиц — 254. Принудительная построчная изоляция включена у 247. Действующих индексов — 1043.

Знак `?` после типа означает допустимый `NULL`. Для каждой таблицы перечислены столбцы, первичные и внешние ключи, ограничения уникальности и исключения. Определения частичных индексов, триггеров и проверок значений находятся в [миграциях](../packages/db/migrations).

Файл создаёт `pnpm docs:schema` в отдельной временной базе из тестового профиля. Сверка без изменения файла выполняется командой `pnpm docs:schema --check`.

- [Организации и вход](#организации-и-вход)
- [Права и проекты](#права-и-проекты)
- [Поля и процессы](#поля-и-процессы)
- [Задачи и обсуждения](#задачи-и-обсуждения)
- [Формы и файлы](#формы-и-файлы)
- [Доски и выпуски](#доски-и-выпуски)
- [Поиск и отчётность](#поиск-и-отчётность)
- [Планирование и цели](#планирование-и-цели)
- [Портфель и обязательства](#портфель-и-обязательства)
- [Правила и задания](#правила-и-задания)
- [Подключения и разработка](#подключения-и-разработка)
- [Портал и клиенты](#портал-и-клиенты)
- [Обращения и обслуживание](#обращения-и-обслуживание)
- [База знаний и диалоги](#база-знаний-и-диалоги)
- [Каталог активов](#каталог-активов)
- [Эксплуатация и инциденты](#эксплуатация-и-инциденты)
- [Идеи и обратная связь](#идеи-и-обратная-связь)
- [Помощник](#помощник)
- [События и доставка](#события-и-доставка)
- [Служебные данные](#служебные-данные)

## Организации и вход

### tenants

RLS отключена. Индексов — 2.

`id uuid`, `slug text`, `name text`, `timezone text`, `state text`, `access_revision bigint`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `purge_scope uuid`, `purge_count bigint`

- `UNIQUE (slug)`
- `PRIMARY KEY (id)`

### tenant_features

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `profile text`, `modules text[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### organization_policies

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `author_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, version)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### organization_grants

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `policy_id uuid`, `position integer`, `action text`, `effect text`, `user_id uuid?`, `group_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE NULLS NOT DISTINCT (tenant_id, policy_id, action, effect, user_id, group_id)`
- `UNIQUE (tenant_id, policy_id, "position")`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, group_id) REFERENCES groups(tenant_id, id)` · [groups](#groups)
- `FOREIGN KEY (tenant_id, policy_id) REFERENCES organization_policies(tenant_id, id)` · [organization_policies](#organization_policies)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### memberships

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `user_id uuid`, `role text`, `state text`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (user_id) REFERENCES users(id)` · [users](#users)

### users

RLS отключена. Индексов — 2.

`id uuid`, `email text`, `name text`, `locale text`, `timezone text`, `preferences jsonb`, `state text`, `password_hash text`, `email_verified_at timestamp with time zone?`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `form_service boolean`, `rule_service boolean`, `directory_owner uuid?`

- `UNIQUE (email)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (directory_owner) REFERENCES tenants(id)` · [tenants](#tenants)

### sessions

RLS отключена. Индексов — 5.

`id uuid`, `user_id uuid`, `digest text`, `csrf_digest text`, `created_at timestamp with time zone`, `last_seen_at timestamp with time zone`, `expires_at timestamp with time zone`, `revoked_at timestamp with time zone?`, `identity_org uuid?`

- `UNIQUE (digest)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (identity_org) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (user_id) REFERENCES users(id)` · [users](#users)

### auth_tokens

RLS отключена. Индексов — 5.

`id uuid`, `user_id uuid`, `digest text`, `purpose text`, `created_at timestamp with time zone`, `expires_at timestamp with time zone`, `revoked_at timestamp with time zone?`, `mail_attempt integer`, `mail_after timestamp with time zone`, `mail_sent_at timestamp with time zone?`

- `UNIQUE (digest)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (user_id) REFERENCES users(id)` · [users](#users)

### login_attempts

RLS отключена. Индексов — 3.

`id uuid`, `subject_digest text`, `attempted_at timestamp with time zone`

- `PRIMARY KEY (id)`

### invitations

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `email text`, `roles text[]`, `project_id uuid?`, `digest text`, `invited_by uuid`, `expires_at timestamp with time zone`, `accepted_at timestamp with time zone?`, `revoked_at timestamp with time zone?`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `mail_attempt integer`, `mail_after timestamp with time zone`, `mail_sent_at timestamp with time zone?`

- `UNIQUE (digest)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, invited_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### oidc_attempts

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `state_digest text`, `browser_digest text`, `issuer text`, `client_id text`, `user_id uuid?`, `session_id uuid?`, `created_at timestamp with time zone`, `expires_at timestamp with time zone`

- `UNIQUE (state_digest)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE` · [sessions](#sessions)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### oidc_links

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `user_id uuid`, `issuer text`, `subject text`, `created_at timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issuer, subject)`
- `UNIQUE (tenant_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### profile_commands

RLS отключена. Индексов — 3.

`id uuid`, `user_id uuid`, `key text`, `fingerprint text`, `profile jsonb`, `expires_at timestamp with time zone`

- `UNIQUE (user_id, key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (user_id) REFERENCES users(id)` · [users](#users)

### profile_field_grants

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `user_id uuid?`, `field text`, `can_read boolean`, `can_write boolean`, `role text?`

- `UNIQUE (tenant_id, brand_id, user_id, field)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, brand_id, role, field)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id) REFERENCES service_brands(tenant_id, id)` · [service_brands](#service_brands)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### groups

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `name text`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### group_members

RLS принудительная. Индексов — 4.

`id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `tenant_id uuid`, `group_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, group_id, user_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, group_id) REFERENCES groups(tenant_id, id)` · [groups](#groups)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### directory_tokens

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `owner_id uuid`, `name text`, `digest text`, `scopes text[]`, `created_at timestamp with time zone`, `expires_at timestamp with time zone`, `revoked_at timestamp with time zone?`

- `UNIQUE (digest)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### scim_groups

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `group_id uuid`, `external_id text?`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `deleted_at timestamp with time zone?`

- `UNIQUE (tenant_id, group_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, group_id) REFERENCES groups(tenant_id, id)` · [groups](#groups)

### scim_users

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `user_id uuid`, `external_id text?`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `deleted_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### personal_tokens

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `user_id uuid`, `name text`, `digest text`, `scopes text[]`, `expires_at timestamp with time zone`, `revoked_at timestamp with time zone?`, `extension_id uuid?`, `asset_source_id uuid?`

- `UNIQUE (digest)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, user_id, asset_source_id) REFERENCES asset_import_sources(tenant_id, owner_id, id)` · [asset_import_sources](#asset_import_sources)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, extension_id) REFERENCES extension_installs(tenant_id, id)` · [extension_installs](#extension_installs)

## Права и проекты

### projects

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `key text`, `name text`, `kind text`, `management_mode text`, `template text`, `template_revision integer`, `next_number bigint`, `scheme_id uuid`, `settings jsonb`, `archived_at timestamp with time zone?`, `permission_scheme_id uuid?`, `default_security_level_id uuid?`, `default_assignee_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, id, permission_scheme_id) REFERENCES permission_schemes(tenant_id, project_id, id)` · [permission_schemes](#permission_schemes)
- `FOREIGN KEY (tenant_id, default_assignee_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, id, default_security_level_id) REFERENCES security_levels(tenant_id, project_id, id)` · [security_levels](#security_levels)
- `FOREIGN KEY (tenant_id, scheme_id) REFERENCES schemes(tenant_id, id)` · [schemes](#schemes)

### project_members

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `user_id uuid`, `role text`, `state text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### project_roles

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `code text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, code)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### grants

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `permission_scheme_id uuid`, `action text`, `effect text`, `role text?`, `user_id uuid?`, `group_id uuid?`, `position integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE NULLS NOT DISTINCT (tenant_id, permission_scheme_id, action, effect, role, user_id, group_id)`
- `UNIQUE (tenant_id, permission_scheme_id, "position")`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, group_id) REFERENCES groups(tenant_id, id)` · [groups](#groups)
- `FOREIGN KEY (tenant_id, permission_scheme_id) REFERENCES permission_schemes(tenant_id, id)` · [permission_schemes](#permission_schemes)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### permission_schemes

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `author_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `UNIQUE (tenant_id, project_id, version)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### role_bindings

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `permission_scheme_id uuid`, `role text`, `user_id uuid?`, `group_id uuid?`, `position integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, permission_scheme_id, "position")`
- `UNIQUE NULLS NOT DISTINCT (tenant_id, permission_scheme_id, role, user_id, group_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, group_id) REFERENCES groups(tenant_id, id)` · [groups](#groups)
- `FOREIGN KEY (tenant_id, project_id, permission_scheme_id) REFERENCES permission_schemes(tenant_id, project_id, id)` · [permission_schemes](#permission_schemes)
- `FOREIGN KEY (tenant_id, project_id, role) REFERENCES project_roles(tenant_id, project_id, code)` · [project_roles](#project_roles)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### security_levels

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `name text`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### security_level_members

RLS принудительная. Индексов — 3.

`id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `tenant_id uuid`, `level_id uuid`, `user_id uuid?`, `group_id uuid?`, `role text?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE NULLS NOT DISTINCT (tenant_id, level_id, user_id, group_id, role)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, group_id) REFERENCES groups(tenant_id, id)` · [groups](#groups)
- `FOREIGN KEY (tenant_id, level_id) REFERENCES security_levels(tenant_id, id)` · [security_levels](#security_levels)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### teams

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `owner_id uuid`, `board_id uuid?`, `name text`, `description text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, id, owner_id) REFERENCES team_members(tenant_id, team_id, user_id) DEFERRABLE INITIALLY DEFERRED` · [team_members](#team_members)
- `FOREIGN KEY (tenant_id, board_id) REFERENCES boards(tenant_id, id)` · [boards](#boards)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### team_members

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `team_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, team_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

## Поля и процессы

### components

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `name text`, `lead_id uuid?`, `auto_assign boolean`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, lead_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### custom_fields

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `name text`, `project_id uuid?`, `kind text`, `active boolean`, `read_roles text[]`, `write_roles text[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, id, kind)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### field_contexts

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `field_id uuid`, `project_id uuid?`, `type_id uuid?`, `default_value jsonb?`

- `UNIQUE NULLS NOT DISTINCT (tenant_id, field_id, project_id, type_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, field_id) REFERENCES custom_fields(tenant_id, id)` · [custom_fields](#custom_fields)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, type_id) REFERENCES issue_types(tenant_id, id)` · [issue_types](#issue_types)

### field_options

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `field_id uuid`, `name text`, `position integer`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, field_id) REFERENCES custom_fields(tenant_id, id)` · [custom_fields](#custom_fields)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### issue_types

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `level smallint`, `parent_levels smallint[]`, `code text`, `name text`, `name_en text`, `position integer`, `active boolean`

- `UNIQUE (tenant_id, code)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### priorities

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `code text`, `name text`, `name_en text`, `position integer`, `active boolean`

- `UNIQUE (tenant_id, code)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### resolutions

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `code text`, `name text`, `name_en text`, `position integer`, `active boolean`

- `UNIQUE (tenant_id, code)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### scheme_bindings

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `type_id uuid`, `scheme_version_id uuid`, `workflow_version_id uuid`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, scheme_version_id, type_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, scheme_version_id) REFERENCES scheme_versions(tenant_id, id)` · [scheme_versions](#scheme_versions)
- `FOREIGN KEY (tenant_id, type_id) REFERENCES issue_types(tenant_id, id)` · [issue_types](#issue_types)
- `FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES workflow_versions(tenant_id, id)` · [workflow_versions](#workflow_versions)

### scheme_versions

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `scheme_id uuid`, `revision integer`, `state text`, `graph jsonb?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, scheme_id, revision)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, scheme_id) REFERENCES schemes(tenant_id, id)` · [schemes](#schemes)

### schemes

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `name text`, `management_mode text`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### screen_fields

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `context_id uuid`, `operation text`, `position integer`, `required boolean`

- `UNIQUE (tenant_id, context_id, operation)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, context_id) REFERENCES field_contexts(tenant_id, id) ON DELETE CASCADE` · [field_contexts](#field_contexts)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### statuses

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `category text`, `code text`, `name text`, `name_en text`, `position integer`, `active boolean`

- `UNIQUE (tenant_id, code)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### transitions

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `workflow_version_id uuid`, `code text`, `name text`, `name_en text`, `position integer`, `from_status_id uuid`, `to_status_id uuid`, `conditions jsonb`, `validators jsonb`, `form jsonb`, `actions jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, workflow_version_id, from_status_id, code)`
- `UNIQUE (tenant_id, workflow_version_id, from_status_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, from_status_id) REFERENCES statuses(tenant_id, id)` · [statuses](#statuses)
- `FOREIGN KEY (tenant_id, to_status_id) REFERENCES statuses(tenant_id, id)` · [statuses](#statuses)
- `FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES workflow_versions(tenant_id, id)` · [workflow_versions](#workflow_versions)

### workflows

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `code text`, `name text`, `name_en text`, `active boolean`

- `UNIQUE (tenant_id, code)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### workflow_drafts

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `author_id uuid`, `base_id uuid`, `project_id uuid?`, `graph jsonb`, `replacements jsonb`, `state text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, base_id) REFERENCES scheme_versions(tenant_id, id)` · [scheme_versions](#scheme_versions)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### workflow_migration_items

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `job_id uuid`, `issue_id uuid`, `from_status_id uuid`, `to_status_id uuid`, `resolution_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, job_id, issue_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, from_status_id) REFERENCES statuses(tenant_id, id)` · [statuses](#statuses)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, job_id) REFERENCES jobs(tenant_id, id)` · [jobs](#jobs)
- `FOREIGN KEY (tenant_id, resolution_id) REFERENCES resolutions(tenant_id, id)` · [resolutions](#resolutions)
- `FOREIGN KEY (tenant_id, to_status_id) REFERENCES statuses(tenant_id, id)` · [statuses](#statuses)

### workflow_versions

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `workflow_id uuid`, `revision integer`, `state text`, `initial_status_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, workflow_id, revision)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, initial_status_id) REFERENCES statuses(tenant_id, id)` · [statuses](#statuses)
- `FOREIGN KEY (tenant_id, workflow_id) REFERENCES workflows(tenant_id, id)` · [workflows](#workflows)

## Задачи и обсуждения

### issues

RLS принудительная. Индексов — 14.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `key text`, `type_id uuid`, `status_id uuid`, `resolution_id uuid?`, `summary text`, `description text`, `creator_id uuid?`, `reporter_id uuid?`, `assignee_id uuid?`, `priority_id uuid`, `security_level_id uuid?`, `parent_id uuid?`, `workflow_version_id uuid`, `resolved_at timestamp with time zone?`, `flagged boolean`, `start_date date?`, `due_date date?`, `points numeric(12,2)?`, `original_seconds bigint?`, `remaining_seconds bigint?`, `archived_at timestamp with time zone?`, `deleted_at timestamp with time zone?`, `search_document tsvector?`, `archive_operation_id uuid?`, `trash_operation_id uuid?`, `purged_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, key)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, project_id, security_level_id) REFERENCES security_levels(tenant_id, project_id, id)` · [security_levels](#security_levels)
- `FOREIGN KEY (tenant_id, id, key) REFERENCES issue_keys(tenant_id, current_issue_id, key) DEFERRABLE INITIALLY DEFERRED` · [issue_keys](#issue_keys)
- `FOREIGN KEY (tenant_id, project_id, parent_id) REFERENCES issues(tenant_id, project_id, id) DEFERRABLE` · [issues](#issues)
- `FOREIGN KEY (tenant_id, assignee_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, creator_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, priority_id) REFERENCES priorities(tenant_id, id)` · [priorities](#priorities)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, reporter_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, resolution_id) REFERENCES resolutions(tenant_id, id)` · [resolutions](#resolutions)
- `FOREIGN KEY (tenant_id, status_id) REFERENCES statuses(tenant_id, id)` · [statuses](#statuses)
- `FOREIGN KEY (tenant_id, type_id) REFERENCES issue_types(tenant_id, id)` · [issue_types](#issue_types)
- `FOREIGN KEY (tenant_id, workflow_version_id) REFERENCES workflow_versions(tenant_id, id)` · [workflow_versions](#workflow_versions)

### issue_keys

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `key text`, `issue_id uuid?`, `is_current boolean`, `current_issue_id uuid?`

- `UNIQUE (tenant_id, current_issue_id)`
- `UNIQUE (tenant_id, current_issue_id, key)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### issue_changes

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `issue_id uuid`, `issue_version bigint`, `actor_id uuid`, `occurred_at timestamp with time zone`, `kind text`, `before_data jsonb`, `after_data jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, issue_version)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### issue_components

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `issue_id uuid`, `component_id uuid`, `position integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, component_id)`
- `UNIQUE (tenant_id, issue_id, "position")`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, component_id) REFERENCES components(tenant_id, project_id, id)` · [components](#components)
- `FOREIGN KEY (tenant_id, project_id, issue_id) REFERENCES issues(tenant_id, project_id, id)` · [issues](#issues)

### issue_field_values

RLS принудительная. Индексов — 11.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `issue_id uuid`, `field_id uuid`, `kind text`, `value jsonb`, `text_value text?`, `number_value numeric?`, `date_value date?`, `instant_value timestamp with time zone?`, `bool_value boolean?`, `user_id uuid?`, `option_ids uuid[]?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, field_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, field_id, kind) REFERENCES custom_fields(tenant_id, id, kind) DEFERRABLE INITIALLY DEFERRED` · [custom_fields](#custom_fields)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### issue_labels

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `issue_id uuid`, `label text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### issue_links

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `source_id uuid`, `target_id uuid`, `kind text`

- `UNIQUE (tenant_id, source_id, target_id, kind)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, source_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, target_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### issue_purges

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `occurred_at timestamp with time zone`, `ordinal bigint`, `reserved_keys text[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, ordinal)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### issue_recurrences

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `issue_id uuid`, `current_issue_id uuid`, `actor_id uuid`, `configuration jsonb`, `next_at timestamp with time zone?`, `completion_id uuid?`, `active boolean`, `error_code text?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, completion_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id, current_issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### issue_releases

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `issue_id uuid`, `release_id uuid`, `kind text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, release_id, kind)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, issue_id) REFERENCES issues(tenant_id, project_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id, release_id) REFERENCES releases(tenant_id, project_id, id)` · [releases](#releases)

### issue_votes

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `issue_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### issue_watchers

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `issue_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### purged_transitions

RLS принудительная. Индексов — 2.

`id uuid`, `tenant_id uuid`, `occurred_at timestamp with time zone`, `from_status_id uuid`, `to_status_id uuid`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### comment_drafts

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `issue_id uuid`, `author_id uuid`, `body text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, author_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### comments

RLS принудительная. Индексов — 7.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `issue_id uuid`, `author_id uuid`, `parent_id uuid?`, `body text`, `visibility text`, `edited_at timestamp with time zone?`, `deleted_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, issue_id, parent_id) REFERENCES comments(tenant_id, issue_id, id)` · [comments](#comments)

### worklogs

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `issue_id uuid`, `author_id uuid`, `started_at timestamp with time zone`, `seconds bigint`, `note text?`, `deleted_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

## Формы и файлы

### forms

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `type_id uuid`, `mode text`, `title text`, `questions jsonb`, `service_id uuid`, `current_revision_id uuid?`

- `UNIQUE (service_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, id, current_revision_id) REFERENCES form_revisions(tenant_id, form_id, id)` · [form_revisions](#form_revisions)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, service_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, type_id) REFERENCES issue_types(tenant_id, id)` · [issue_types](#issue_types)

### form_policy

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `enabled boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### form_revisions

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `form_id uuid`, `schema jsonb`

- `UNIQUE (tenant_id, form_id, id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, form_id) REFERENCES forms(tenant_id, id)` · [forms](#forms)

### form_routes

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `form_id uuid`, `revision_id uuid`, `token_digest text`

- `UNIQUE (tenant_id, form_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, form_id, revision_id) REFERENCES form_revisions(tenant_id, form_id, id)` · [form_revisions](#form_revisions)

### form_submissions

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `revision_id uuid`, `issue_id uuid`, `submitter_id uuid?`, `receipt uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id)`
- `UNIQUE (tenant_id, receipt)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, revision_id) REFERENCES form_revisions(tenant_id, id)` · [form_revisions](#form_revisions)
- `FOREIGN KEY (tenant_id, submitter_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### form_windows

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `form_id uuid`, `address_digest text`, `samples timestamp with time zone[]`

- `UNIQUE (tenant_id, form_id, address_digest)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, form_id) REFERENCES forms(tenant_id, id)` · [forms](#forms)

### attachments

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `issue_id uuid`, `comment_id uuid?`, `uploader_id uuid`, `selection_id uuid?`, `kind text`, `filename text`, `size_bytes integer?`, `media_type text?`, `object_key text?`, `url text?`, `state text`, `reason text?`, `deleted_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id, comment_id) REFERENCES comments(tenant_id, issue_id, id)` · [comments](#comments)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, object_key) REFERENCES attachment_objects(tenant_id, object_key)` · [attachment_objects](#attachment_objects)
- `FOREIGN KEY (tenant_id, uploader_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### attachment_holds

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `object_key text`, `expires_at timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, object_key) REFERENCES attachment_objects(tenant_id, object_key)` · [attachment_objects](#attachment_objects)

### attachment_objects

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `object_key text`, `expires_at timestamp with time zone`, `sha256 text`, `storage_version text?`, `upload_key text?`, `upload_fingerprint text?`, `action text?`, `attempt integer`, `next_at timestamp with time zone`, `lease_id uuid?`, `lease_until timestamp with time zone?`, `purged_at timestamp with time zone?`, `retained_bytes integer?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, object_key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

## Доски и выпуски

### boards

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid?`, `name text`, `kind text`, `layout jsonb`, `filter_id uuid?`, `home_project_id uuid`, `is_primary boolean`, `follows_workflow boolean`, `parallel_sprints boolean`, `estimate_unit text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, filter_id) REFERENCES filters(tenant_id, id) ON DELETE RESTRICT` · [filters](#filters)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, home_project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### board_column_statuses

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `board_id uuid`, `column_id uuid`, `status_id uuid`

- `UNIQUE (tenant_id, board_id, status_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, board_id, column_id) REFERENCES board_columns(tenant_id, board_id, id)` · [board_columns](#board_columns)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, status_id) REFERENCES statuses(tenant_id, id)` · [statuses](#statuses)

### board_columns

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `board_id uuid`, `name text`, `name_en text`, `position integer`, `wip_min integer?`, `wip_max integer?`, `include_subtasks boolean`

- `UNIQUE (tenant_id, board_id, id)`
- `UNIQUE (tenant_id, board_id, "position") DEFERRABLE INITIALLY DEFERRED`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, board_id) REFERENCES boards(tenant_id, id)` · [boards](#boards)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### board_quick_filters

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `board_id uuid`, `name text`, `query text`, `position integer`

- `UNIQUE (tenant_id, board_id, "position") DEFERRABLE INITIALLY DEFERRED`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, board_id) REFERENCES boards(tenant_id, id)` · [boards](#boards)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### board_ranks

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `board_id uuid`, `issue_id uuid`, `rank_value bigint`, `in_backlog boolean`

- `UNIQUE (tenant_id, board_id, issue_id)`
- `UNIQUE (tenant_id, board_id, rank_value) DEFERRABLE INITIALLY DEFERRED`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, board_id) REFERENCES boards(tenant_id, id)` · [boards](#boards)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### sprints

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `board_id uuid`, `name text`, `goal text`, `state text`, `starts_at timestamp with time zone?`, `ends_at timestamp with time zone?`, `started_at timestamp with time zone?`, `closed_at timestamp with time zone?`, `estimate_unit text?`, `event_seq bigint`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, board_id) REFERENCES boards(tenant_id, id)` · [boards](#boards)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### sprint_events

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `sprint_id uuid`, `issue_id uuid`, `seq bigint`, `occurred_at timestamp with time zone`, `event_type text`, `before_data jsonb?`, `after_data jsonb?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, sprint_id, seq)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, sprint_id) REFERENCES sprints(tenant_id, id)` · [sprints](#sprints)

### sprint_memberships

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `sprint_id uuid`, `issue_id uuid`, `joined_at timestamp with time zone`, `left_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, sprint_id) REFERENCES sprints(tenant_id, id)` · [sprints](#sprints)

### releases

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `name text`, `description text`, `start_date date?`, `target_date date?`, `state text`, `released_at timestamp with time zone?`, `archived_at timestamp with time zone?`, `deleted_at timestamp with time zone?`, `merged_into_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, project_id, merged_into_id) REFERENCES releases(tenant_id, project_id, id)` · [releases](#releases)

### release_snapshots

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `release_id uuid`, `items jsonb`, `warnings jsonb`, `decision jsonb`, `actor_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, release_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, release_id) REFERENCES releases(tenant_id, id)` · [releases](#releases)

### release_note_previews

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `release_id uuid`, `user_id uuid`, `connection_id uuid`, `destination text`, `digest text`, `expires_at timestamp with time zone`, `request jsonb`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, release_id) REFERENCES releases(tenant_id, id)` · [releases](#releases)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### release_templates

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `name text`, `fields text[]`, `group_by text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

## Поиск и отчётность

### filters

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `owner_id uuid`, `name text`, `jql text`, `columns text[]`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### filter_digests

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `subscription_id uuid`, `recipient_id uuid`, `scheduled_at timestamp with time zone`, `issue_ids uuid[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, subscription_id, scheduled_at)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, subscription_id, recipient_id) REFERENCES filter_subscriptions(tenant_id, id, recipient_id) ON DELETE CASCADE` · [filter_subscriptions](#filter_subscriptions)

### filter_grants

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `filter_id uuid`, `subject_id uuid`, `role text`

- `UNIQUE (tenant_id, filter_id, subject_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, filter_id) REFERENCES filters(tenant_id, id) ON DELETE CASCADE` · [filters](#filters)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, subject_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### filter_subscriptions

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `filter_id uuid`, `recipient_id uuid`, `schedule jsonb`, `timezone text`, `send_empty boolean`, `next_at timestamp with time zone`

- `UNIQUE (tenant_id, filter_id, recipient_id, timezone, schedule)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, id, recipient_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, filter_id) REFERENCES filters(tenant_id, id) ON DELETE CASCADE` · [filters](#filters)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, recipient_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### favorites

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `user_id uuid`, `project_id uuid?`, `issue_id uuid?`, `board_id uuid?`, `filter_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, user_id, board_id)`
- `UNIQUE (tenant_id, user_id, filter_id)`
- `UNIQUE (tenant_id, user_id, issue_id)`
- `UNIQUE (tenant_id, user_id, project_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, board_id) REFERENCES boards(tenant_id, id) ON DELETE CASCADE` · [boards](#boards)
- `FOREIGN KEY (tenant_id, filter_id) REFERENCES filters(tenant_id, id) ON DELETE CASCADE` · [filters](#filters)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### recent_items

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `viewed_at timestamp with time zone`, `user_id uuid`, `project_id uuid?`, `issue_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, user_id, issue_id)`
- `UNIQUE (tenant_id, user_id, project_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### saved_views

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `owner_id uuid`, `filter_id uuid?`, `name text`, `kind text`, `visibility text`, `layout jsonb`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, filter_id) REFERENCES filters(tenant_id, id) ON DELETE RESTRICT` · [filters](#filters)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### dashboards

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `owner_id uuid`, `version bigint`, `name text`, `project_id uuid?`, `is_default boolean`, `visibility text`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### dashboard_grants

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `dashboard_id uuid`, `subject_id uuid`, `role text`

- `UNIQUE (tenant_id, dashboard_id, subject_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, dashboard_id) REFERENCES dashboards(tenant_id, id) ON DELETE CASCADE` · [dashboards](#dashboards)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, subject_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### dashboard_widgets

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `dashboard_id uuid`, `title text`, `type text`, `source_type text`, `source_id uuid`, `metric text`, `group_fields text[]`, `filter_jql text?`, `settings jsonb`, `position smallint`, `width smallint`, `height smallint`

- `UNIQUE (tenant_id, dashboard_id, "position")`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, dashboard_id) REFERENCES dashboards(tenant_id, id) ON DELETE CASCADE` · [dashboards](#dashboards)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### report_run_items

RLS принудительная. Индексов — 4.

`tenant_id uuid`, `id uuid`, `version bigint`, `run_id uuid`, `series_id uuid`, `issue_id uuid`, `segment text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, run_id, series_id, issue_id, segment)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, run_id) REFERENCES report_runs(tenant_id, id) ON DELETE CASCADE` · [report_runs](#report_runs)

### report_runs

RLS принудительная. Индексов — 3.

`tenant_id uuid`, `id uuid`, `version bigint`, `actor_id uuid`, `source_type text`, `source_id uuid`, `parameters jsonb`, `snapshot_at timestamp with time zone`, `permission_revision bigint`, `expires_at timestamp with time zone`, `event_ids uuid[]?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

## Планирование и цели

### plans

RLS принудительная. Индексов — 2.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `author_id uuid`, `name text`, `start_date date`, `end_date date`, `timezone text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### plan_allocations

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `scenario_id uuid`, `user_id uuid`, `issue_id uuid?`, `week_start date`, `kind text`, `seconds integer`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, scenario_id) REFERENCES plan_scenarios(tenant_id, id)` · [plan_scenarios](#plan_scenarios)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### plan_capacities

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `scenario_id uuid`, `team_id uuid`, `board_id uuid`, `sprint_id uuid?`, `period_start date`, `period_end date`, `unit text`, `capacity numeric(12,2)`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, scenario_id, team_id, period_start)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, board_id) REFERENCES boards(tenant_id, id)` · [boards](#boards)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, scenario_id) REFERENCES plan_scenarios(tenant_id, id)` · [plan_scenarios](#plan_scenarios)
- `FOREIGN KEY (tenant_id, sprint_id) REFERENCES sprints(tenant_id, id)` · [sprints](#sprints)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)

### plan_changes

RLS принудительная. Индексов — 1.

`tenant_id uuid`, `scenario_id uuid`, `snapshot_id uuid`, `issue_id uuid`, `base_version bigint`, `base_values jsonb`, `changes jsonb`, `automatic boolean`

- `PRIMARY KEY (tenant_id, scenario_id, issue_id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, scenario_id, snapshot_id) REFERENCES plan_scenarios(tenant_id, id, snapshot_id)` · [plan_scenarios](#plan_scenarios)
- `FOREIGN KEY (tenant_id, snapshot_id, issue_id) REFERENCES plan_snapshot_items(tenant_id, snapshot_id, issue_id)` · [plan_snapshot_items](#plan_snapshot_items)

### plan_projects

RLS принудительная. Индексов — 1.

`tenant_id uuid`, `plan_id uuid`, `project_id uuid`

- `PRIMARY KEY (tenant_id, plan_id, project_id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, plan_id) REFERENCES plans(tenant_id, id)` · [plans](#plans)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### plan_release_members

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `plan_release_id uuid`, `release_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, plan_release_id, release_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, plan_release_id) REFERENCES plan_releases(tenant_id, id)` · [plan_releases](#plan_releases)
- `FOREIGN KEY (tenant_id, release_id) REFERENCES releases(tenant_id, id)` · [releases](#releases)

### plan_releases

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `scenario_id uuid`, `name text`, `target_date date?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, scenario_id) REFERENCES plan_scenarios(tenant_id, id)` · [plan_scenarios](#plan_scenarios)

### plan_scenarios

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `plan_id uuid`, `snapshot_id uuid`, `snapshot_at timestamp with time zone`, `name text`, `view_settings jsonb`, `skipped jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, id, snapshot_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, plan_id, snapshot_id) REFERENCES plan_snapshots(tenant_id, plan_id, id)` · [plan_snapshots](#plan_snapshots)

### plan_snapshot_items

RLS принудительная. Индексов — 1.

`tenant_id uuid`, `snapshot_id uuid`, `issue_id uuid`, `base_version bigint`, `start_date date?`, `due_date date?`, `points numeric(12,2)?`, `seconds bigint?`, `team_id uuid?`, `initiative_id uuid?`, `dependencies jsonb`

- `PRIMARY KEY (tenant_id, snapshot_id, issue_id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, initiative_id) REFERENCES portfolio_initiatives(tenant_id, id)` · [portfolio_initiatives](#portfolio_initiatives)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, snapshot_id) REFERENCES plan_snapshots(tenant_id, id)` · [plan_snapshots](#plan_snapshots)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)

### plan_snapshots

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `plan_id uuid`, `snapshot_at timestamp with time zone`, `sources jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, plan_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, plan_id) REFERENCES plans(tenant_id, id)` · [plans](#plans)

### plan_sources

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `plan_id uuid`, `source_type text`, `source_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, plan_id, source_type, source_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, plan_id) REFERENCES plans(tenant_id, id)` · [plans](#plans)

### goals

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `owner_id uuid`, `team_id uuid?`, `name text`, `description text`, `start_date date`, `end_date date`, `labels text[]`, `state text`, `unit text?`, `baseline double precision?`, `target double precision?`, `current_value double precision?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)

### goal_links

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `goal_id uuid`, `kind text`, `issue_id uuid?`, `project_id uuid?`, `is_primary boolean`, `sync_name boolean`, `sync_dates boolean`, `sync_labels boolean`

- `UNIQUE (tenant_id, goal_id, issue_id)`
- `UNIQUE (tenant_id, goal_id, project_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, goal_id) REFERENCES goals(tenant_id, id)` · [goals](#goals)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### goal_notices

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `update_id uuid`, `user_id uuid`, `read boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, update_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, update_id) REFERENCES goal_updates(tenant_id, id)` · [goal_updates](#goal_updates)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### goal_subscriptions

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `goal_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, goal_id, user_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, goal_id) REFERENCES goals(tenant_id, id)` · [goals](#goals)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### goal_updates

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `goal_id uuid`, `goal_version bigint`, `author_id uuid`, `body text`, `state text`, `current_value double precision?`, `link_ids uuid[]`

- `UNIQUE (tenant_id, goal_id, goal_version)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, goal_id) REFERENCES goals(tenant_id, id)` · [goals](#goals)

## Портфель и обязательства

### portfolio_initiatives

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `name text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### portfolio_parents

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `issue_id uuid`, `parent_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, parent_id) REFERENCES portfolio_initiatives(tenant_id, id)` · [portfolio_initiatives](#portfolio_initiatives)

### portfolio_programs

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `goal_id uuid`, `manager_id uuid`, `name text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, goal_id) REFERENCES goals(tenant_id, id)` · [goals](#goals)
- `FOREIGN KEY (tenant_id, manager_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### portfolio_work

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `source text`, `connection_id uuid`, `external_id text`, `native_id text?`, `team_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, source, connection_id, external_id)`
- `UNIQUE (tenant_id, source, connection_id, native_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, source, connection_id, external_id) REFERENCES import_mappings(tenant_id, source, connection_id, external_id)` · [import_mappings](#import_mappings)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)

### program_increments

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `program_id uuid`, `name text`, `scenario_id uuid`, `scenario_version bigint`, `start_date date`, `end_date date`, `epic_ids uuid[]`, `baseline_no integer`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, id, baseline_no) REFERENCES increment_baselines(tenant_id, increment_id, baseline_no) DEFERRABLE INITIALLY DEFERRED` · [increment_baselines](#increment_baselines)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, program_id) REFERENCES portfolio_programs(tenant_id, id)` · [portfolio_programs](#portfolio_programs)
- `FOREIGN KEY (tenant_id, scenario_id) REFERENCES plan_scenarios(tenant_id, id)` · [plan_scenarios](#plan_scenarios)

### increment_baselines

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `increment_id uuid`, `baseline_no integer`, `scenario_id uuid`, `scenario_version bigint`, `start_date date`, `end_date date`, `author_id uuid`, `items jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, increment_id, baseline_no)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, increment_id) REFERENCES program_increments(tenant_id, id)` · [program_increments](#program_increments)
- `FOREIGN KEY (tenant_id, scenario_id) REFERENCES plan_scenarios(tenant_id, id)` · [plan_scenarios](#plan_scenarios)

### team_commitments

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `increment_id uuid`, `team_id uuid`, `scenario_version bigint`, `baseline_no integer`, `state text`, `items jsonb`, `decided_by uuid?`, `decided_at timestamp with time zone?`, `note text?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, increment_id, team_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, decided_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, increment_id, baseline_no) REFERENCES increment_baselines(tenant_id, increment_id, baseline_no)` · [increment_baselines](#increment_baselines)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)

### commitment_answers

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `increment_id uuid`, `baseline_no integer`, `team_id uuid`, `state text`, `author_id uuid`, `note text?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, increment_id, baseline_no) REFERENCES increment_baselines(tenant_id, increment_id, baseline_no)` · [increment_baselines](#increment_baselines)
- `FOREIGN KEY (tenant_id, increment_id, team_id) REFERENCES team_commitments(tenant_id, increment_id, team_id)` · [team_commitments](#team_commitments)

## Правила и задания

### rules

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `owner_id uuid`, `state text`, `revision integer`, `next_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, id, revision) REFERENCES rule_versions(tenant_id, rule_id, revision) DEFERRABLE INITIALLY DEFERRED` · [rule_versions](#rule_versions)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### rule_agents

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id)`
- `UNIQUE (tenant_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### rule_occurrences

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `recurrence_id uuid`, `issue_id uuid`, `scheduled_at timestamp with time zone`, `completion_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, recurrence_id, completion_id)`
- `UNIQUE (tenant_id, recurrence_id, scheduled_at)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, completion_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, recurrence_id) REFERENCES issue_recurrences(tenant_id, id)` · [issue_recurrences](#issue_recurrences)

### rule_projects

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `rule_id uuid`, `revision integer`, `project_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, rule_id, revision, project_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, rule_id, revision) REFERENCES rule_versions(tenant_id, rule_id, revision)` · [rule_versions](#rule_versions)

### rule_runs

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `rule_id uuid`, `revision integer`, `actor_id uuid`, `initiator_id uuid?`, `project_id uuid?`, `issue_id uuid?`, `event_id uuid?`, `scheduled_at timestamp with time zone?`, `missed_from timestamp with time zone?`, `state text`, `error_code text?`, `finished_at timestamp with time zone?`, `actions integer`, `elapsed_ms integer`, `sequence integer`, `next_at timestamp with time zone`, `ancestry uuid[]`, `stack jsonb`, `target_position integer`, `initialized boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, rule_id, revision, event_id)`
- `UNIQUE (tenant_id, rule_id, revision, scheduled_at)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, event_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, initiator_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, rule_id, revision, actor_id) REFERENCES rule_versions(tenant_id, rule_id, revision, actor_id)` · [rule_versions](#rule_versions)
- `FOREIGN KEY (tenant_id, rule_id, revision, project_id) REFERENCES rule_projects(tenant_id, rule_id, revision, project_id)` · [rule_projects](#rule_projects)

### rule_steps

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `run_id uuid`, `sequence integer`, `node_id text`, `branch_target_id uuid`, `issue_id uuid?`, `iteration integer`, `kind text`, `state text`, `detail text`, `delivery_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, run_id, node_id, branch_target_id, iteration)`
- `UNIQUE (tenant_id, run_id, sequence)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, run_id) REFERENCES rule_runs(tenant_id, id)` · [rule_runs](#rule_runs)

### rule_targets

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `run_id uuid`, `position integer`, `issue_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, run_id, issue_id)`
- `UNIQUE (tenant_id, run_id, "position")`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, run_id) REFERENCES rule_runs(tenant_id, id)` · [rule_runs](#rule_runs)

### rule_versions

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `rule_id uuid`, `revision integer`, `actor_id uuid`, `definition jsonb`, `trigger_event text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, rule_id, revision, actor_id)`
- `UNIQUE (tenant_id, rule_id, revision)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, rule_id) REFERENCES rules(tenant_id, id)` · [rules](#rules)

### jobs

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `author_id uuid`, `access_revision bigint`, `correlation_id uuid`, `kind text`, `state text`, `phase text`, `progress integer`, `error_count integer`, `error_code text?`, `parameters jsonb`, `cursor_id uuid?`, `draft_id uuid?`, `result_expires_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, draft_id) REFERENCES workflow_drafts(tenant_id, id)` · [workflow_drafts](#workflow_drafts)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### job_projects

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `job_id uuid`, `project_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, job_id, project_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, job_id) REFERENCES jobs(tenant_id, id)` · [jobs](#jobs)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### batch_plans

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `actor_id uuid`, `access_revision bigint`, `operation text`, `parameters jsonb`, `expires_at timestamp with time zone`, `state text`, `job_id uuid?`, `import_total integer`, `import_pending integer`, `import_failed integer`, `import_success integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, job_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, job_id) REFERENCES jobs(tenant_id, id)` · [jobs](#jobs)

### batch_rows

RLS принудительная. Индексов — 8.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `plan_id uuid`, `row_number integer`, `group_id uuid`, `root boolean`, `issue_id uuid?`, `expected_version bigint?`, `workflow_version_id uuid?`, `scheme_version_id uuid?`, `project_id uuid?`, `command jsonb?`, `preview jsonb?`, `state text`, `error_code text?`, `execution_order integer?`, `parent_row integer?`, `result_version bigint?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, plan_id, issue_id)`
- `UNIQUE (tenant_id, plan_id, row_number)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, plan_id) REFERENCES batch_plans(tenant_id, id)` · [batch_plans](#batch_plans)
- `FOREIGN KEY (tenant_id, plan_id, parent_row) REFERENCES batch_rows(tenant_id, plan_id, row_number) DEFERRABLE INITIALLY DEFERRED` · [batch_rows](#batch_rows)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### export_items

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `job_id uuid`, `position bigint`, `issue_id uuid`, `expected_version bigint`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, job_id, issue_id)`
- `UNIQUE (tenant_id, job_id, "position")`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, job_id) REFERENCES jobs(tenant_id, id)` · [jobs](#jobs)

### import_mappings

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `source text`, `connection_id uuid`, `external_id text`, `issue_id uuid?`

- `UNIQUE (tenant_id, issue_id)`
- `UNIQUE (tenant_id, source, connection_id, external_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id) ON DELETE SET NULL (issue_id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, source, connection_id) REFERENCES import_origins(tenant_id, source, id)` · [import_origins](#import_origins)

### import_origins

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `source text`, `name text`

- `UNIQUE (tenant_id, project_id, source, name)`
- `UNIQUE (tenant_id, source, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### sheet_previews

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `owner_id uuid`, `job_id uuid`, `connection_id uuid`, `spreadsheet_id text`, `range_name text`, `digest text`, `expires_at timestamp with time zone`, `state text`, `event_id uuid?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id, event_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, job_id) REFERENCES jobs(tenant_id, id)` · [jobs](#jobs)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

## Подключения и разработка

### connections

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `owner_id uuid`, `name text`, `provider text`, `state text`, `external_account text`, `scopes text[]`, `project_scope uuid[]`, `reader_ids uuid[]`, `endpoint_origin text?`, `secret_ref uuid?`, `last_sync_at timestamp with time zone?`, `max_age_minutes integer`, `input_sequence bigint`

- `UNIQUE (secret_ref)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, secret_ref) REFERENCES connection_secrets(tenant_id, id)` · [connection_secrets](#connection_secrets)

### connection_secrets

RLS принудительная. Индексов — 2.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `sealed text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### external_issue_links

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `issue_id uuid`, `external_id text`, `kind text`, `url text`, `title text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, connection_id, kind, external_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### external_mappings

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `kind text`, `external_id text`, `local_id uuid`, `source_revision bigint`

- `UNIQUE (tenant_id, connection_id, kind, external_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### inbound_events

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `external_id text`, `digest text`, `state text`

- `UNIQUE (tenant_id, connection_id, external_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### integration_attempts

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `delivery_id uuid`, `attempt integer`, `status integer?`, `code text`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, delivery_id) REFERENCES deliveries(tenant_id, id)` · [deliveries](#deliveries)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### integration_dispatches

RLS принудительная. Индексов — 7.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `subscription_id uuid?`, `source_event_id uuid?`, `delivery_id uuid`, `action_id uuid?`, `subject_id uuid`, `project_id uuid`, `issue_id uuid?`, `body jsonb`

- `UNIQUE (tenant_id, action_id)`
- `UNIQUE (tenant_id, delivery_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, subscription_id, source_event_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id, delivery_id) REFERENCES deliveries(tenant_id, id)` · [deliveries](#deliveries)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, source_event_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id, subject_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, subscription_id, connection_id) REFERENCES webhook_subscriptions(tenant_id, id, connection_id)` · [webhook_subscriptions](#webhook_subscriptions)

### dev_deliveries

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `delivery_id text`, `digest text`, `state text`, `object_id uuid`, `project_id uuid`

- `UNIQUE (tenant_id, connection_id, delivery_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id, project_id, object_id) REFERENCES dev_objects(tenant_id, connection_id, project_id, id)` · [dev_objects](#dev_objects)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### dev_issue_links

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `dev_object_id uuid`, `issue_id uuid`

- `UNIQUE (tenant_id, dev_object_id, issue_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, dev_object_id) REFERENCES dev_objects(tenant_id, id)` · [dev_objects](#dev_objects)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### dev_object_edges

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `project_id uuid`, `from_id uuid`, `to_id uuid`, `relation text`

- `UNIQUE (tenant_id, from_id, to_id, relation)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id, project_id, from_id) REFERENCES dev_objects(tenant_id, connection_id, project_id, id)` · [dev_objects](#dev_objects)
- `FOREIGN KEY (tenant_id, connection_id, project_id, to_id) REFERENCES dev_objects(tenant_id, connection_id, project_id, id)` · [dev_objects](#dev_objects)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### dev_objects

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `project_id uuid`, `kind text`, `external_id text`, `revision bigint`, `state text`, `url text`, `service text?`, `environment text?`, `occurred_at timestamp with time zone`, `completed_at timestamp with time zone?`, `metadata jsonb`

- `UNIQUE (tenant_id, connection_id, kind, external_id)`
- `UNIQUE (tenant_id, connection_id, project_id, id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### dev_references

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `project_id uuid`, `from_id uuid`, `kind text`, `external_id text`

- `UNIQUE (tenant_id, from_id, kind, external_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id, project_id, from_id) REFERENCES dev_objects(tenant_id, connection_id, project_id, id)` · [dev_objects](#dev_objects)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### chat_proposals

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `inbound_id uuid`, `external_user text`, `user_id uuid`, `project_id uuid`, `message_id text`, `message_url text`, `message_text text`, `issue_id uuid?`

- `UNIQUE (tenant_id, connection_id, message_id, user_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, inbound_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, inbound_id) REFERENCES inbound_events(tenant_id, id)` · [inbound_events](#inbound_events)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### extension_installs

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `installed_by uuid`, `manifest jsonb`, `grants text[]`, `state text`, `connection_id uuid?`

- `UNIQUE (tenant_id, id, connection_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, installed_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### webhook_candidates

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `subscription_id uuid`, `event_id uuid`

- `UNIQUE (tenant_id, event_id, subscription_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, event_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, subscription_id) REFERENCES webhook_subscriptions(tenant_id, id)` · [webhook_subscriptions](#webhook_subscriptions)

### webhook_subscriptions

RLS принудительная. Индексов — 7.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `owner_id uuid`, `events text[]`, `message_version integer`, `active boolean`, `filter_id uuid?`, `extension_id uuid?`

- `UNIQUE (tenant_id, id, connection_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, extension_id, connection_id) REFERENCES extension_installs(tenant_id, id, connection_id)` · [extension_installs](#extension_installs)
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id, filter_id) REFERENCES filters(tenant_id, id)` · [filters](#filters)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### sandbox_transfers

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `expires_at timestamp with time zone`, `author_id uuid`, `project_id uuid`, `project_version bigint`, `policy_version bigint`, `base_id uuid`, `input jsonb`, `valid boolean`, `published_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, base_id) REFERENCES scheme_versions(tenant_id, id)` · [scheme_versions](#scheme_versions)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

## Портал и клиенты

### portals

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `slug text`, `name text`, `enabled boolean`

- `UNIQUE (tenant_id, brand_id, id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, slug)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id) REFERENCES service_brands(tenant_id, id)` · [service_brands](#service_brands)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### portal_notices

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `request_id uuid`, `user_id uuid`, `approval_id uuid?`, `comment_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, user_id, approval_id)`
- `UNIQUE (tenant_id, user_id, comment_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, approval_id) REFERENCES approvals(tenant_id, id)` · [approvals](#approvals)
- `FOREIGN KEY (tenant_id, comment_id) REFERENCES comments(tenant_id, id)` · [comments](#comments)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, request_id) REFERENCES service_requests(tenant_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### portal_uploads

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `portal_id uuid`, `request_id uuid?`, `form_revision_id uuid?`, `uploader_id uuid`, `audience text`, `filename text`, `media_type text`, `size_bytes integer`, `object_key text`, `state text`, `reason text?`, `attachment_id uuid?`

- `UNIQUE (tenant_id, attachment_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, object_key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, attachment_id) REFERENCES attachments(tenant_id, id)` · [attachments](#attachments)
- `FOREIGN KEY (tenant_id, brand_id, portal_id) REFERENCES portals(tenant_id, brand_id, id)` · [portals](#portals)
- `FOREIGN KEY (tenant_id, brand_id, request_id) REFERENCES service_requests(tenant_id, brand_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, form_revision_id) REFERENCES form_revisions(tenant_id, id)` · [form_revisions](#form_revisions)
- `FOREIGN KEY (tenant_id, object_key) REFERENCES attachment_objects(tenant_id, object_key)` · [attachment_objects](#attachment_objects)
- `FOREIGN KEY (tenant_id, uploader_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### brand_routes

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `project_id uuid`, `service_name text?`, `position integer`

- `UNIQUE (tenant_id, brand_id, "position")`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id) REFERENCES service_brands(tenant_id, id)` · [service_brands](#service_brands)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### service_brands

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `slug text`, `name text`, `locale text`, `theme text`, `channels text[]`, `team_ids uuid[]`, `assistant text`, `profile_role_version bigint`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, slug)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### service_channels

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `portal_id uuid`, `project_id uuid`, `request_type_id uuid`, `name text`, `kind text`, `enabled boolean`, `sealed_key text`

- `UNIQUE (tenant_id, brand_id, id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, portal_id, project_id, request_type_id) REFERENCES request_types(tenant_id, brand_id, portal_id, project_id, id)` · [request_types](#request_types)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### channel_messages

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `channel_id uuid`, `external_event_id text`, `fingerprint text`, `sender_email text`, `sender_id uuid?`, `confirmed_at timestamp with time zone?`, `state text`, `reason text?`, `attempts integer`, `payload jsonb?`, `request_id uuid?`, `conversation_id uuid?`

- `UNIQUE (tenant_id, channel_id, external_event_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, channel_id) REFERENCES service_channels(tenant_id, brand_id, id)` · [service_channels](#service_channels)
- `FOREIGN KEY (tenant_id, brand_id, sender_id) REFERENCES customer_profiles(tenant_id, brand_id, user_id)` · [customer_profiles](#customer_profiles)
- `FOREIGN KEY (tenant_id, channel_id, conversation_id, request_id) REFERENCES channel_threads(tenant_id, channel_id, id, request_id)` · [channel_threads](#channel_threads)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### channel_threads

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `channel_id uuid`, `request_id uuid`

- `UNIQUE (tenant_id, channel_id, id, request_id)`
- `UNIQUE (tenant_id, channel_id, request_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, channel_id) REFERENCES service_channels(tenant_id, brand_id, id)` · [service_channels](#service_channels)
- `FOREIGN KEY (tenant_id, brand_id, request_id) REFERENCES service_requests(tenant_id, brand_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### customer_org_members

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `org_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, org_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, org_id) REFERENCES customer_orgs(tenant_id, brand_id, id)` · [customer_orgs](#customer_orgs)
- `FOREIGN KEY (tenant_id, brand_id, user_id) REFERENCES customer_profiles(tenant_id, brand_id, user_id)` · [customer_profiles](#customer_profiles)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### customer_orgs

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `name text`, `active boolean`

- `UNIQUE (tenant_id, brand_id, id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id) REFERENCES service_brands(tenant_id, id)` · [service_brands](#service_brands)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### customer_profiles

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `user_id uuid`, `active boolean`, `products text[]`, `terms text`, `notes text`

- `UNIQUE (tenant_id, brand_id, user_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id) REFERENCES service_brands(tenant_id, id)` · [service_brands](#service_brands)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

## Обращения и обслуживание

### service_queues

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `parent_id uuid?`, `position integer`, `name text`, `jql text`, `columns text[]`, `sla jsonb?`, `deleted_at timestamp with time zone?`, `is_default boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, project_id, parent_id) REFERENCES service_queues(tenant_id, project_id, id)` · [service_queues](#service_queues)

### service_requests

RLS принудительная. Индексов — 10.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `portal_id uuid`, `project_id uuid`, `request_type_id uuid`, `issue_id uuid`, `requester_id uuid`, `channel text`, `answers jsonb`, `form_revision_id uuid`, `public_summary text`, `service_title text`, `public_status text`, `closed boolean`, `shared_org_id uuid?`, `assignment_revision bigint`

- `UNIQUE (issue_id)`
- `UNIQUE (tenant_id, brand_id, id)`
- `UNIQUE (tenant_id, id, issue_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, portal_id, project_id, request_type_id) REFERENCES request_types(tenant_id, brand_id, portal_id, project_id, id)` · [request_types](#request_types)
- `FOREIGN KEY (tenant_id, brand_id, requester_id) REFERENCES customer_profiles(tenant_id, brand_id, user_id)` · [customer_profiles](#customer_profiles)
- `FOREIGN KEY (tenant_id, brand_id, shared_org_id) REFERENCES customer_orgs(tenant_id, brand_id, id)` · [customer_orgs](#customer_orgs)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, form_revision_id) REFERENCES form_revisions(tenant_id, id)` · [form_revisions](#form_revisions)
- `FOREIGN KEY (tenant_id, project_id, issue_id) REFERENCES issues(tenant_id, project_id, id)` · [issues](#issues)

### service_calendars

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `code text`, `definition jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, version, code)`
- `UNIQUE (tenant_id, project_id, version, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### request_types

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `portal_id uuid`, `project_id uuid`, `type_id uuid`, `name text`, `form_id uuid`, `form_revision_id uuid`, `status_map jsonb`, `enabled boolean`

- `UNIQUE (tenant_id, brand_id, portal_id, project_id, id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, portal_id) REFERENCES portals(tenant_id, brand_id, id)` · [portals](#portals)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, form_id, form_revision_id) REFERENCES form_revisions(tenant_id, form_id, id)` · [form_revisions](#form_revisions)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, type_id) REFERENCES issue_types(tenant_id, id)` · [issue_types](#issue_types)

### request_events

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `request_id uuid`, `actor_id uuid`, `kind text`, `comment_id uuid?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, comment_id) REFERENCES comments(tenant_id, id)` · [comments](#comments)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, request_id) REFERENCES service_requests(tenant_id, id)` · [service_requests](#service_requests)

### request_forms

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `request_id uuid`, `form_revision_id uuid`, `visibility text`, `author_id uuid`, `answers jsonb?`, `answered_by uuid?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, answered_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, form_revision_id) REFERENCES form_revisions(tenant_id, id)` · [form_revisions](#form_revisions)
- `FOREIGN KEY (tenant_id, request_id) REFERENCES service_requests(tenant_id, id)` · [service_requests](#service_requests)

### request_participants

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `request_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, request_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, request_id) REFERENCES service_requests(tenant_id, brand_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id, brand_id, user_id) REFERENCES customer_profiles(tenant_id, brand_id, user_id)` · [customer_profiles](#customer_profiles)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### request_ratings

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `request_id uuid`, `user_id uuid`, `score smallint`, `comment text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, request_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, request_id, user_id) REFERENCES service_requests(tenant_id, brand_id, id, requester_id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### approval_rules

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `workflow_version_id uuid`, `status_id uuid`, `policy text`, `quorum integer`, `voters_source uuid[]`, `approve_transition_id uuid`, `reject_transition_id uuid`, `approve_resolution_id uuid?`, `reject_resolution_id uuid?`, `cancel_transition_ids uuid[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, workflow_version_id, status_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, approve_resolution_id) REFERENCES resolutions(tenant_id, id)` · [resolutions](#resolutions)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, reject_resolution_id) REFERENCES resolutions(tenant_id, id)` · [resolutions](#resolutions)
- `FOREIGN KEY (tenant_id, workflow_version_id, status_id, approve_transition_id) REFERENCES transitions(tenant_id, workflow_version_id, from_status_id, id)` · [transitions](#transitions)
- `FOREIGN KEY (tenant_id, workflow_version_id, status_id, reject_transition_id) REFERENCES transitions(tenant_id, workflow_version_id, from_status_id, id)` · [transitions](#transitions)

### approval_voters

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `approval_id uuid`, `user_id uuid`, `decision text?`, `comment text?`, `voted_at timestamp with time zone?`

- `UNIQUE (tenant_id, approval_id, user_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, approval_id) REFERENCES approvals(tenant_id, id)` · [approvals](#approvals)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### approvals

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `closed_at timestamp with time zone?`, `rule_id uuid`, `issue_id uuid`, `round integer`, `state text`, `policy text`, `quorum integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id, round)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, rule_id) REFERENCES approval_rules(tenant_id, id)` · [approval_rules](#approval_rules)

### sla_cycles

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `request_id uuid`, `metric text`, `policy_id uuid`, `cycle_no integer`, `state text`, `target_seconds integer`, `elapsed_seconds bigint`, `started_at timestamp with time zone`, `due_at timestamp with time zone?`, `breached_at timestamp with time zone?`, `finished_at timestamp with time zone?`, `next_check_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, request_id, metric, cycle_no)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, metric, target_seconds, policy_id) REFERENCES sla_policies(tenant_id, project_id, metric, target_seconds, id)` · [sla_policies](#sla_policies)
- `FOREIGN KEY (tenant_id, project_id, request_id) REFERENCES service_requests(tenant_id, project_id, id)` · [service_requests](#service_requests)

### sla_intervals

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `cycle_id uuid`, `started_at timestamp with time zone`, `ended_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, cycle_id) REFERENCES sla_cycles(tenant_id, id)` · [sla_cycles](#sla_cycles)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### sla_policies

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `calendar_id uuid`, `metric text`, `priority integer`, `target_seconds integer`, `definition jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, metric, target_seconds, id)`
- `UNIQUE (tenant_id, project_id, version, metric, priority)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, version, calendar_id) REFERENCES service_calendars(tenant_id, project_id, version, id)` · [service_calendars](#service_calendars)

## База знаний и диалоги

### knowledge_articles

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `portal_id uuid`, `project_id uuid`, `title text`, `body text`, `language text`, `audience text`, `organization_ids uuid[]`, `state text`, `published_revision_id uuid?`

- `UNIQUE (tenant_id, brand_id, id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, id, published_revision_id) REFERENCES article_revisions(tenant_id, article_id, id)` · [article_revisions](#article_revisions)
- `FOREIGN KEY (tenant_id, brand_id, portal_id) REFERENCES portals(tenant_id, brand_id, id)` · [portals](#portals)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### article_opens

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `revision_id uuid`, `user_id uuid`, `request_id uuid?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, request_id) REFERENCES service_requests(tenant_id, brand_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id, brand_id, revision_id) REFERENCES article_revisions(tenant_id, brand_id, id)` · [article_revisions](#article_revisions)
- `FOREIGN KEY (tenant_id, brand_id, user_id) REFERENCES customer_profiles(tenant_id, brand_id, user_id)` · [customer_profiles](#customer_profiles)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### article_ratings

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `revision_id uuid`, `user_id uuid`, `request_id uuid?`, `helpful boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, revision_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, request_id) REFERENCES service_requests(tenant_id, brand_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id, brand_id, revision_id) REFERENCES article_revisions(tenant_id, brand_id, id)` · [article_revisions](#article_revisions)
- `FOREIGN KEY (tenant_id, brand_id, user_id) REFERENCES customer_profiles(tenant_id, brand_id, user_id)` · [customer_profiles](#customer_profiles)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### article_revisions

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `article_id uuid`, `article_version bigint`, `title text`, `body text`, `language text`, `audience text`, `organization_ids uuid[]`

- `UNIQUE (tenant_id, article_id, article_version)`
- `UNIQUE (tenant_id, article_id, id)`
- `UNIQUE (tenant_id, brand_id, id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, article_id) REFERENCES knowledge_articles(tenant_id, brand_id, id)` · [knowledge_articles](#knowledge_articles)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### article_shares

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `request_id uuid`, `article_id uuid`, `issue_id uuid`, `comment_id uuid`

- `UNIQUE (tenant_id, comment_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, article_id) REFERENCES knowledge_articles(tenant_id, brand_id, id)` · [knowledge_articles](#knowledge_articles)
- `FOREIGN KEY (tenant_id, brand_id, request_id) REFERENCES service_requests(tenant_id, brand_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id, comment_id) REFERENCES comments(tenant_id, issue_id, id)` · [comments](#comments)
- `FOREIGN KEY (tenant_id, request_id, issue_id) REFERENCES service_requests(tenant_id, id, issue_id)` · [service_requests](#service_requests)

### service_dialogues

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `brand_id uuid`, `portal_id uuid`, `project_id uuid`, `request_type_id uuid`, `form_revision_id uuid`, `customer_id uuid`, `state text`, `reason text?`, `turn_count integer`, `policy_version bigint?`, `deadline timestamp with time zone?`, `purge_after timestamp with time zone`, `request_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, request_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, brand_id, customer_id) REFERENCES customer_profiles(tenant_id, brand_id, user_id)` · [customer_profiles](#customer_profiles)
- `FOREIGN KEY (tenant_id, brand_id, portal_id, project_id, request_type_id) REFERENCES request_types(tenant_id, brand_id, portal_id, project_id, id)` · [request_types](#request_types)
- `FOREIGN KEY (tenant_id, brand_id, request_id) REFERENCES service_requests(tenant_id, brand_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, form_revision_id) REFERENCES form_revisions(tenant_id, id)` · [form_revisions](#form_revisions)

### service_dialogue_turns

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `dialogue_id uuid`, `position integer`, `question text?`, `candidate_ids uuid[]`, `quote text?`, `article_id uuid?`, `revision_id uuid?`

- `UNIQUE (tenant_id, dialogue_id, "position")`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, article_id, revision_id) REFERENCES article_revisions(tenant_id, article_id, id)` · [article_revisions](#article_revisions)
- `FOREIGN KEY (tenant_id, dialogue_id) REFERENCES service_dialogues(tenant_id, id) ON DELETE CASCADE` · [service_dialogues](#service_dialogues)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### ai_dialog_charges

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `dialog_id uuid`

- `UNIQUE (tenant_id, dialog_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

## Каталог активов

### assets

RLS принудительная. Индексов — 9.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `schema_id uuid`, `type_id uuid`, `asset_key text`, `status text`, `owner_id uuid?`, `attributes jsonb`

- `UNIQUE (tenant_id, schema_id, id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, type_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, schema_id, type_id) REFERENCES asset_types(tenant_id, schema_id, id)` · [asset_types](#asset_types)

### asset_attributes

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `type_id uuid`, `key text`, `name text`, `kind text`, `required boolean`, `is_unique boolean`, `restricted boolean`, `options text[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, type_id, id)`
- `UNIQUE (tenant_id, type_id, key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, type_id) REFERENCES asset_types(tenant_id, id) ON DELETE CASCADE` · [asset_types](#asset_types)

### asset_history

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `asset_id uuid`, `actor_id uuid`, `action text`, `changes jsonb`

- `UNIQUE (tenant_id, asset_id, version)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, asset_id) REFERENCES assets(tenant_id, id)` · [assets](#assets)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### asset_import_sources

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `schema_id uuid`, `owner_id uuid`, `name text`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, owner_id, id)`
- `UNIQUE (tenant_id, schema_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, schema_id) REFERENCES asset_schemas(tenant_id, id)` · [asset_schemas](#asset_schemas)

### asset_links

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `source_id uuid`, `target_id uuid`, `kind text`, `attribute_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, source_id, attribute_id)`
- `UNIQUE (tenant_id, source_id, target_id, kind)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, attribute_id) REFERENCES asset_attributes(tenant_id, id)` · [asset_attributes](#asset_attributes)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, source_id) REFERENCES assets(tenant_id, id)` · [assets](#assets)
- `FOREIGN KEY (tenant_id, target_id) REFERENCES assets(tenant_id, id)` · [assets](#assets)

### asset_loans

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `asset_id uuid`, `request_id uuid`, `recipient_id uuid`, `asset_key text`, `type_name text`, `issued_by uuid`, `returned_by uuid?`, `returned_at timestamp with time zone?`, `disposition text?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, asset_id) REFERENCES assets(tenant_id, id)` · [assets](#assets)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issued_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, recipient_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, request_id) REFERENCES service_requests(tenant_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id, returned_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### asset_schemas

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `key text`, `name text`, `link_kinds text[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### asset_source_keys

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `schema_id uuid`, `source_id uuid`, `asset_id uuid`, `external_id text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, source_id, asset_id)`
- `UNIQUE (tenant_id, source_id, external_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, schema_id, asset_id) REFERENCES assets(tenant_id, schema_id, id)` · [assets](#assets)
- `FOREIGN KEY (tenant_id, schema_id, source_id) REFERENCES asset_import_sources(tenant_id, schema_id, id)` · [asset_import_sources](#asset_import_sources)

### asset_types

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `schema_id uuid`, `key text`, `name text`, `statuses text[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, schema_id, id)`
- `UNIQUE (tenant_id, schema_id, key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, schema_id) REFERENCES asset_schemas(tenant_id, id)` · [asset_schemas](#asset_schemas)

### asset_unique_values

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `type_id uuid`, `attribute_id uuid`, `asset_id uuid`, `normalized text`

- `UNIQUE (tenant_id, asset_id, attribute_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, type_id, attribute_id, normalized)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, type_id, asset_id) REFERENCES assets(tenant_id, type_id, id)` · [assets](#assets)
- `FOREIGN KEY (tenant_id, type_id, attribute_id) REFERENCES asset_attributes(tenant_id, type_id, id) ON DELETE CASCADE` · [asset_attributes](#asset_attributes)

### issue_assets

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `asset_id uuid`, `issue_id uuid`

- `UNIQUE (tenant_id, asset_id, issue_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, asset_id) REFERENCES assets(tenant_id, id)` · [assets](#assets)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

## Эксплуатация и инциденты

### services

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `team_id uuid`, `owner_id uuid`, `name text`, `criticality text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)

### service_dependencies

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `service_id uuid`, `dependency_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, service_id, dependency_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, dependency_id) REFERENCES services(tenant_id, id)` · [services](#services)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, service_id) REFERENCES services(tenant_id, id)` · [services](#services)

### service_alerts

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `service_id uuid`, `connection_id uuid`, `external_event_id text`, `group_id uuid`, `incident_id uuid?`, `kind text`, `summary text`, `severity text`, `occurred_at timestamp with time zone`

- `UNIQUE (tenant_id, connection_id, external_event_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, service_id, connection_id) REFERENCES alert_connections(tenant_id, service_id, id)` · [alert_connections](#alert_connections)
- `FOREIGN KEY (tenant_id, service_id, group_id) REFERENCES alert_groups(tenant_id, service_id, id)` · [alert_groups](#alert_groups)
- `FOREIGN KEY (tenant_id, service_id, incident_id) REFERENCES incident_details(tenant_id, service_id, id)` · [incident_details](#incident_details)

### alert_connections

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `service_id uuid`, `author_id uuid`, `name text`, `sealed_key text`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, service_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, service_id) REFERENCES services(tenant_id, id)` · [services](#services)

### alert_groups

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `service_id uuid`, `fingerprint text`, `summary text`, `severity text`, `first_at timestamp with time zone`, `last_at timestamp with time zone`, `recovered_at timestamp with time zone?`, `incident_id uuid?`, `event_count integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, service_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, service_id) REFERENCES services(tenant_id, id)` · [services](#services)
- `FOREIGN KEY (tenant_id, service_id, incident_id) REFERENCES incident_details(tenant_id, service_id, id)` · [incident_details](#incident_details)

### escalation_policies

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `service_id uuid`, `team_id uuid`, `owner_id uuid`, `backup_id uuid`, `backup_after_seconds integer`, `owner_after_seconds integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, service_id, version)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, backup_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, service_id) REFERENCES services(tenant_id, id)` · [services](#services)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)

### on_call_shifts

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `team_id uuid`, `user_id uuid`, `start_at timestamp with time zone`, `end_at timestamp with time zone`, `time_zone text`, `override boolean`, `deleted_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, team_id) REFERENCES teams(tenant_id, id)` · [teams](#teams)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### incident_actions

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `incident_id uuid`, `issue_id uuid`, `author_id uuid`, `owner_id uuid`, `title text`, `due_date date`

- `UNIQUE (issue_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, project_id, incident_id) REFERENCES incident_details(tenant_id, project_id, id)` · [incident_details](#incident_details)
- `FOREIGN KEY (tenant_id, project_id, issue_id) REFERENCES issues(tenant_id, project_id, id)` · [issues](#issues)

### incident_details

RLS принудительная. Индексов — 7.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `service_id uuid`, `issue_id uuid`, `severity text`, `started_at timestamp with time zone`, `acknowledged_at timestamp with time zone?`, `acknowledged_by uuid?`, `recovered_at timestamp with time zone?`, `closed_at timestamp with time zone?`, `timeline text?`, `lessons text?`, `no_actions_reason text?`

- `UNIQUE (issue_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `UNIQUE (tenant_id, service_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, acknowledged_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, issue_id) REFERENCES issues(tenant_id, project_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id, service_id) REFERENCES services(tenant_id, project_id, id)` · [services](#services)

### incident_escalations

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `incident_id uuid`, `policy_id uuid`, `actor_id uuid`, `recipient_id uuid?`, `step text`, `channel text`, `result text`, `scheduled_at timestamp with time zone`, `processed_at timestamp with time zone?`, `sent_at timestamp with time zone?`, `notification_id uuid?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, incident_id, step)`
- `UNIQUE (tenant_id, notification_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, incident_id) REFERENCES incident_details(tenant_id, id)` · [incident_details](#incident_details)
- `FOREIGN KEY (tenant_id, notification_id) REFERENCES notifications(tenant_id, id)` · [notifications](#notifications)
- `FOREIGN KEY (tenant_id, policy_id) REFERENCES escalation_policies(tenant_id, id)` · [escalation_policies](#escalation_policies)
- `FOREIGN KEY (tenant_id, recipient_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### incident_publications

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `update_id uuid`, `request_id uuid`, `comment_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, update_id, request_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, comment_id) REFERENCES comments(tenant_id, id)` · [comments](#comments)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, request_id) REFERENCES service_requests(tenant_id, id)` · [service_requests](#service_requests)
- `FOREIGN KEY (tenant_id, update_id) REFERENCES incident_updates(tenant_id, id)` · [incident_updates](#incident_updates)

### incident_requests

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `incident_id uuid`, `request_id uuid`, `author_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, incident_id, request_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, incident_id) REFERENCES incident_details(tenant_id, project_id, id)` · [incident_details](#incident_details)
- `FOREIGN KEY (tenant_id, project_id, request_id) REFERENCES service_requests(tenant_id, project_id, id)` · [service_requests](#service_requests)

### incident_updates

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `incident_id uuid`, `author_id uuid`, `impact text`, `next_update_at timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, incident_id) REFERENCES incident_details(tenant_id, id)` · [incident_details](#incident_details)

### change_rounds

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `change_id uuid`, `round integer`, `parameters jsonb`

- `UNIQUE (tenant_id, change_id, round)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, change_id) REFERENCES change_windows(tenant_id, id)` · [change_windows](#change_windows)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### change_voters

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `change_id uuid`, `round integer`, `user_id uuid`, `decision text?`, `comment text?`, `voted_at timestamp with time zone?`

- `UNIQUE (tenant_id, change_id, round, user_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, change_id, round) REFERENCES change_rounds(tenant_id, change_id, round)` · [change_rounds](#change_rounds)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### change_windows

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `issue_id uuid`, `service_id uuid`, `author_id uuid`, `round integer`, `environment text`, `artifact_ref text`, `risk text`, `start_at timestamp with time zone`, `end_at timestamp with time zone`, `verification_plan text`, `rollback_plan text`, `state text`, `run_id uuid?`, `started_at timestamp with time zone?`, `finished_at timestamp with time zone?`, `result text?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, issue_id)`
- `UNIQUE (tenant_id, run_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, author_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, issue_id) REFERENCES issues(tenant_id, project_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id, service_id) REFERENCES services(tenant_id, project_id, id)` · [services](#services)

### problem_details

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `service_id uuid`, `project_id uuid`, `issue_id uuid`, `root_cause text`, `workaround text`, `closed_at timestamp with time zone?`

- `UNIQUE (issue_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, service_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, issue_id) REFERENCES issues(tenant_id, project_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, project_id, service_id) REFERENCES services(tenant_id, project_id, id)` · [services](#services)

### problem_incidents

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `service_id uuid`, `incident_id uuid`, `problem_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, problem_id, incident_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, service_id, incident_id) REFERENCES incident_details(tenant_id, service_id, id)` · [incident_details](#incident_details)
- `FOREIGN KEY (tenant_id, service_id, problem_id) REFERENCES problem_details(tenant_id, service_id, id)` · [problem_details](#problem_details)

## Идеи и обратная связь

### discovery_grants

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `user_id uuid`, `role text`, `allow_create boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### discovery_settings

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `fields jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### ideas

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `type_id uuid`, `owner_id uuid`, `created_by uuid`, `title text`, `problem text`, `hypothesis text`, `expected_effect text`, `metric text`, `target numeric(20,6)`, `actual numeric(20,6)?`, `measured_at timestamp with time zone?`, `stage text`, `rejection_reason text?`, `reach integer?`, `impact numeric(3,2)?`, `confidence_pct numeric(7,4)?`, `effort numeric(14,6)?`, `rice numeric?`, `rank_value integer`, `start_date date?`, `end_date date?`, `mode text`, `level smallint`, `fields jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, project_id, type_id) REFERENCES idea_types(tenant_id, project_id, id)` · [idea_types](#idea_types)

### idea_deliveries

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `idea_id uuid`, `issue_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, idea_id, issue_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, idea_id) REFERENCES ideas(tenant_id, id)` · [ideas](#ideas)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### idea_events

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `idea_id uuid`, `actor_id uuid`, `action text`, `stage text`, `body text?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, idea_id) REFERENCES ideas(tenant_id, id)` · [ideas](#ideas)

### idea_links

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `problem_id uuid`, `solution_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, problem_id, solution_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, problem_id) REFERENCES ideas(tenant_id, project_id, id)` · [ideas](#ideas)
- `FOREIGN KEY (tenant_id, project_id, solution_id) REFERENCES ideas(tenant_id, project_id, id)` · [ideas](#ideas)

### idea_signals

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `idea_id uuid`, `signal_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, idea_id, signal_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, idea_id) REFERENCES ideas(tenant_id, project_id, id)` · [ideas](#ideas)
- `FOREIGN KEY (tenant_id, project_id, signal_id) REFERENCES feedback_signals(tenant_id, project_id, id)` · [feedback_signals](#feedback_signals)

### idea_types

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `name text`, `active boolean`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### idea_views

RLS принудительная. Индексов — 2.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `name text`, `layout text`, `ordering text`, `stage text?`, `removed_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### idea_votes

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `idea_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, idea_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, idea_id) REFERENCES ideas(tenant_id, id)` · [ideas](#ideas)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### feedback_items

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `source_id uuid`, `external_key text`, `submitted_by uuid`, `import_fingerprint text`, `revision integer`, `approved_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `UNIQUE (tenant_id, project_id, source_id, external_key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, project_id, id, revision) REFERENCES feedback_revisions(tenant_id, project_id, item_id, revision) DEFERRABLE INITIALLY DEFERRED` · [feedback_revisions](#feedback_revisions)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, source_id) REFERENCES feedback_sources(tenant_id, project_id, id)` · [feedback_sources](#feedback_sources)
- `FOREIGN KEY (tenant_id, submitted_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### feedback_readers

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `item_id uuid`, `user_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, item_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, item_id) REFERENCES feedback_items(tenant_id, id)` · [feedback_items](#feedback_items)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### feedback_revisions

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `item_id uuid`, `revision integer`, `customer_id text`, `author text`, `organization_id text`, `organization text`, `occurred_at timestamp with time zone`, `body text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, item_id, revision)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, item_id) REFERENCES feedback_items(tenant_id, project_id, id)` · [feedback_items](#feedback_items)

### feedback_signals

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `created_by uuid`, `title text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, created_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES discovery_settings(tenant_id, project_id)` · [discovery_settings](#discovery_settings)

### feedback_sources

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `name text`, `owner_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, owner_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES discovery_settings(tenant_id, project_id)` · [discovery_settings](#discovery_settings)

### signal_excerpts

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `project_id uuid`, `signal_id uuid`, `item_id uuid`, `revision integer`, `start_offset integer`, `end_offset integer`, `position integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, signal_id, item_id, revision, start_offset, end_offset)`
- `UNIQUE (tenant_id, signal_id, "position")`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id, item_id, revision) REFERENCES feedback_revisions(tenant_id, project_id, item_id, revision)` · [feedback_revisions](#feedback_revisions)
- `FOREIGN KEY (tenant_id, project_id, signal_id) REFERENCES feedback_signals(tenant_id, project_id, id)` · [feedback_signals](#feedback_signals)

## Помощник

### ai_settings

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `enabled boolean`, `deployment text?`, `policy jsonb?`, `updated_by uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, updated_by) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### ai_projects

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `settings_id uuid`, `project_id uuid`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, project_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, settings_id) REFERENCES ai_settings(tenant_id, id)` · [ai_settings](#ai_settings)

### ai_sessions

RLS принудительная. Индексов — 7.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `actor_id uuid`, `project_id uuid`, `settings_id uuid`, `policy_version bigint`, `mode text`, `state text`, `request jsonb?`, `source_hash text`, `review jsonb?`, `failure text?`, `expires_at timestamp with time zone?`, `lease_until timestamp with time zone?`, `purge_after timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)
- `FOREIGN KEY (tenant_id, settings_id) REFERENCES ai_settings(tenant_id, id)` · [ai_settings](#ai_settings)

### ai_targets

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `session_id uuid`, `issue_id uuid`, `issue_version bigint`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, session_id, issue_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id) ON DELETE CASCADE` · [issues](#issues)
- `FOREIGN KEY (tenant_id, session_id) REFERENCES ai_sessions(tenant_id, id) ON DELETE CASCADE` · [ai_sessions](#ai_sessions)

### ai_approvals

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `session_id uuid`, `proposal_id uuid`, `actor_id uuid`, `digest text`, `result jsonb`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, proposal_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, session_id, proposal_id) REFERENCES ai_proposals(tenant_id, session_id, id) ON DELETE CASCADE` · [ai_proposals](#ai_proposals)

### ai_proposals

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `session_id uuid`, `position integer`, `action jsonb?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, session_id, id)`
- `UNIQUE (tenant_id, session_id, "position")`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, session_id) REFERENCES ai_sessions(tenant_id, id) ON DELETE CASCADE` · [ai_sessions](#ai_sessions)

### ai_usage

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `request_id uuid`, `channel text`, `model text`, `currency text`, `input_per_million integer`, `output_per_million integer`, `input_tokens integer?`, `output_tokens integer?`, `metered_at timestamp with time zone?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, request_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

## События и доставка

### audit_log

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `actor_id uuid?`, `subject_id uuid?`, `action text`, `target_type text`, `target_id uuid?`, `outcome text`, `changes jsonb`, `trace_id text`, `occurred_at timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### lifecycle_events

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `issue_id uuid`, `operation_id uuid`, `root_id uuid`, `previous_state text`, `action text`, `actor_id uuid`, `occurred_at timestamp with time zone`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, operation_id, issue_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, root_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)

### outbox_events

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `aggregate_type text`, `aggregate_id uuid`, `aggregate_version bigint`, `event_seq integer`, `event_type text`, `schema_version integer`, `actor_id uuid?`, `correlation_id uuid`, `causation_id uuid?`, `payload jsonb`, `occurred_at timestamp with time zone`

- `UNIQUE (tenant_id, aggregate_type, aggregate_id, aggregate_version, event_seq)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### processed_events

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `event_id uuid`, `consumer text`, `processed_at timestamp with time zone`

- `UNIQUE (tenant_id, consumer, event_id)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, event_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### event_journal

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `event_id uuid`, `position bigint`, `aggregate_type text`, `aggregate_id uuid`, `aggregate_version bigint`, `event_seq integer`, `event_type text`, `occurred_at timestamp with time zone`, `projected_at timestamp with time zone`

- `UNIQUE (tenant_id, event_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, "position")`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, event_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### deliveries

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `event_id uuid`, `consumer text`, `state text`, `attempt integer`, `next_at timestamp with time zone`, `lease_until timestamp with time zone?`, `lease_token uuid?`, `error_code text?`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`

- `UNIQUE (tenant_id, event_id, consumer)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, event_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### notifications

RLS принудительная. Индексов — 6.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `event_id uuid`, `user_id uuid`, `actor_id uuid`, `issue_id uuid`, `comment_id uuid?`, `kind text`, `channel text`, `read boolean`, `message text?`, `device_id uuid?`

- `UNIQUE (tenant_id, event_id, user_id, channel)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, event_id) REFERENCES outbox_events(tenant_id, id)` · [outbox_events](#outbox_events)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id, comment_id) REFERENCES comments(tenant_id, issue_id, id)` · [comments](#comments)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### provider_deliveries

RLS принудительная. Индексов — 5.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `connection_id uuid`, `actor_id uuid`, `project_id uuid`, `delivery_id uuid`, `preview_id uuid?`, `issue_id uuid?`, `destination text`, `operation text`, `result_url text?`

- `UNIQUE (tenant_id, delivery_id)`
- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, preview_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id, actor_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)
- `FOREIGN KEY (tenant_id, connection_id) REFERENCES connections(tenant_id, id)` · [connections](#connections)
- `FOREIGN KEY (tenant_id, delivery_id) REFERENCES deliveries(tenant_id, id)` · [deliveries](#deliveries)
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, issue_id) REFERENCES issues(tenant_id, id)` · [issues](#issues)
- `FOREIGN KEY (tenant_id, preview_id) REFERENCES release_note_previews(tenant_id, id)` · [release_note_previews](#release_note_previews)
- `FOREIGN KEY (tenant_id, project_id) REFERENCES projects(tenant_id, id)` · [projects](#projects)

### push_subscriptions

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `user_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `encrypted_subscription text`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, user_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

## Служебные данные

### schema_migrations

RLS отключена. Индексов — 1.

`name text`, `checksum text`, `applied_at timestamp with time zone`

- `PRIMARY KEY (name)`

### idempotency_records

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `subject_id text`, `method text`, `path text`, `key text`, `fingerprint text`, `response_status integer?`, `response_body jsonb?`, `response_headers jsonb?`, `expires_at timestamp with time zone`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `access_revision bigint?`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, subject_id, method, path, key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### quota_counters

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `resource text`, `maximum bigint?`, `used bigint`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, resource)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### quota_files

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `object_key text`, `size_bytes integer`, `refs bigint`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, object_key)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, object_key) REFERENCES attachment_objects(tenant_id, object_key)` · [attachment_objects](#attachment_objects)

### rate_limits

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `read integer`, `write integer`, `search integer`, `public_form integer`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)

### rate_windows

RLS принудительная. Индексов — 3.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `user_id uuid`, `kind text`, `samples timestamp with time zone[]`

- `UNIQUE (tenant_id, id)`
- `UNIQUE (tenant_id, user_id, kind)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, user_id) REFERENCES memberships(tenant_id, user_id)` · [memberships](#memberships)

### usage_entries

RLS принудительная. Индексов — 4.

`id uuid`, `tenant_id uuid`, `version bigint`, `created_at timestamp with time zone`, `updated_at timestamp with time zone`, `resource text`, `external_ref text`, `delta bigint`, `used_after bigint`

- `UNIQUE (tenant_id, external_ref)`
- `UNIQUE (tenant_id, id)`
- `PRIMARY KEY (id)`
- `FOREIGN KEY (tenant_id) REFERENCES tenants(id)` · [tenants](#tenants)
- `FOREIGN KEY (tenant_id, resource) REFERENCES quota_counters(tenant_id, resource)` · [quota_counters](#quota_counters)
