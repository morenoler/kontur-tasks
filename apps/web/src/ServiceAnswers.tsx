import type { FormSchema } from '../../../packages/contracts/src/forms.js'
import type { Values } from './field-model'
import { answerFields } from './form-values'
import { CustomDetails } from './CustomFields'
export function Answers({ form, answers }: { form: FormSchema; answers: Values }) {
  return (
    <dl className="profile-data">
      <CustomDetails fields={answerFields(form, answers)} />
    </dl>
  )
}
