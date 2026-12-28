import type { Generated, ColumnType } from 'kysely'
import type { FormDraft, FormSchema } from '../../contracts/src/forms.js'
import type {} from './index.js'

type Entity = {
  tenant_id: string
  id: Generated<string>
  version: ColumnType<string, number | undefined, number>
  created_at: Generated<Date>
  updated_at: Generated<Date>
}
export type FrozenForm = FormDraft & {
  source_version: number
  fields: FormSchema['questions']
}
declare module './index.js' {
  interface DB {
    form_policy: Entity & { enabled: boolean }
    forms: Entity &
      Omit<FormDraft, 'questions'> & {
        project_id: string
        service_id: string
        questions: ColumnType<FormDraft['questions'], string, string>
        current_revision_id: string | null
      }
    form_revisions: Entity & { form_id: string; schema: ColumnType<FrozenForm, string, never> }
    form_routes: Entity & { form_id: string; revision_id: string; token_digest: string }
    form_submissions: Entity & {
      revision_id: string
      issue_id: string
      submitter_id: string | null
      receipt: Generated<string>
    }
    form_windows: Entity & { form_id: string; address_digest: string; samples: Generated<Date[]> }
  }
}
