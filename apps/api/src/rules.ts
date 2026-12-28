import type { RecurrenceInput, RuleDraft } from '../../../packages/contracts/src/rules.js'
import {
  authorizeRepeat,
  cancelRecurrence,
  getRecurrence,
  setRecurrence,
} from '../../../packages/domain/src/recurrence.js'
import {
  exampleAccess,
  listRuns,
  retryRun,
  runAccess,
  simulate,
  startRun,
  viewRun,
} from '../../../packages/domain/src/rule-runs.js'
import {
  createRule,
  editableProjects,
  listRules,
  readRule,
  setRuleState,
  updateRule,
  type RuleQuery,
} from '../../../packages/domain/src/rules.js'
import type { Routes, TenantContext } from './http.js'

const ruleAccess = ({ tx, actor, params }: TenantContext) => readRule(tx, actor, params.id!)
const repeatAccess = ({ tx, actor, params }: TenantContext) => authorizeRepeat(tx, actor, params.id!)
const issue = (body: unknown) => (body as { issue_id: string }).issue_id
export function registerRules(routes: Routes) {
  routes.tenant('rule.list', ({ tx, actor, query, secret }) =>
    listRules(tx, actor, secret, query as RuleQuery),
  )
  routes.tenant('rule.get', ruleAccess)
  routes.tenant(
    'rule.create',
    ({ tx, actor, body }) => createRule(tx, actor, body as RuleDraft),
    ({ tx, actor, body }) => editableProjects(tx, actor, (body as RuleDraft).scope),
  )
  routes.tenant(
    'rule.update',
    ({ tx, actor, params, body, version }) =>
      updateRule(tx, actor, params.id!, body as Partial<RuleDraft>, version),
    ruleAccess,
  )
  routes.tenant(
    'rule.publish',
    ({ tx, actor, params, version }) => setRuleState(tx, actor, params.id!, true, version),
    ruleAccess,
  )
  routes.tenant(
    'rule.disable',
    ({ tx, actor, params, version }) => setRuleState(tx, actor, params.id!, false, version),
    ruleAccess,
  )
  routes.tenant('rule.simulate', ({ tx, actor, params, body }) =>
    simulate(tx, actor, params.id!, issue(body)),
  )
  routes.tenant(
    'rule.start',
    ({ tx, actor, params, body }) => startRun(tx, actor, params.id!, issue(body)),
    ({ tx, actor, params, body }) => exampleAccess(tx, actor, params.id!, issue(body)),
  )
  routes.tenant('rule.runs', ({ tx, actor, params, secret, query }) =>
    listRuns(tx, actor, params.id!, secret, query as { limit?: number; cursor?: string }),
  )
  routes.tenant('rule.run', ({ tx, actor, params }) => viewRun(tx, actor, params.id!))
  routes.tenant(
    'rule.retry',
    ({ tx, actor, params, version }) => retryRun(tx, actor, params.id!, version),
    ({ tx, actor, params }) => runAccess(tx, actor, params.id!),
  )
  routes.tenant('recurrence.get', ({ tx, actor, params }) => getRecurrence(tx, actor, params.id!))
  routes.tenant(
    'recurrence.put',
    ({ tx, actor, params, body, version }) =>
      setRecurrence(tx, actor, params.id!, body as RecurrenceInput, version),
    repeatAccess,
  )
  routes.tenant(
    'recurrence.delete',
    ({ tx, actor, params, version }) => cancelRecurrence(tx, actor, params.id!, version),
    repeatAccess,
  )
}
