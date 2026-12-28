import { addEntry, editEntry, listEntries } from '../../../packages/domain/src/dictionaries.js'
import type { AddEntry, EditEntry, CatalogQuery } from '../../../packages/contracts/src/dictionaries.js'
import type { Routes, TenantContext } from './http.js'
import type { PageQuery } from '../../../packages/contracts/src/access.js'
import type { FieldQuery, NewField, FieldPatch, Conversion } from '../../../packages/contracts/src/fields.js'
import { configuration } from '../../../packages/domain/src/issue-fields.js'
import { createField, editField, listFields, manageFields } from '../../../packages/domain/src/field-admin.js'
import { previewField, migrateField } from '../../../packages/domain/src/field-migration.js'

export function registerFields(routes: Routes) {
  routes.tenant('catalog.list', ({ tx, actor, params, secret, query }) =>
    listEntries(tx, actor, secret, params.kind!, query as CatalogQuery),
  )
  routes.tenant('catalog.create', ({ tx, actor, params, body }) =>
    addEntry(tx, actor, params.kind!, body as AddEntry),
  )
  routes.tenant('catalog.edit', ({ tx, actor, params, version, body }) =>
    editEntry(tx, actor, params.kind!, params.id!, version!, body as EditEntry),
  )
  routes.tenant('project.configuration', ({ tx, actor, params, query }) =>
    configuration(tx, actor, params.id!, query as FieldQuery),
  )
  const authorize = ({ tx, actor, params }: TenantContext) => manageFields(tx, actor, params.id ?? null)
  for (const prefix of ['projectField.', 'sharedField.']) {
    routes.tenant(prefix + 'list', ({ tx, actor, secret, params, query }) =>
      listFields(tx, actor, secret, params.id ?? null, query as PageQuery),
    )
    routes.tenant(
      prefix + 'create',
      ({ tx, actor, params, body }) => createField(tx, actor, params.id ?? null, body as NewField),
      authorize,
    )
    routes.tenant(
      prefix + 'edit',
      ({ tx, actor, params, body, version }) =>
        editField(tx, actor, params.id ?? null, params.field_id!, version!, body as FieldPatch),
      authorize,
    )
    routes.tenant(prefix + 'preview', ({ tx, actor, secret, params, body }) =>
      previewField(tx, actor, secret, params.id ?? null, params.field_id!, body as Conversion),
    )
    routes.tenant(
      prefix + 'migrate',
      ({ tx, actor, secret, params, body, version }) =>
        migrateField(
          tx,
          actor,
          secret,
          params.id ?? null,
          params.field_id!,
          version!,
          body as Conversion & { preview: string },
        ),
      authorize,
    )
  }
}
