import type { Tx } from '../../db/src/index.js'
import type { AiRequest } from '../../contracts/src/ai-model.js'
import type { AiCommand, AiField } from '../../contracts/src/ai-options.js'
import { operationalTypes } from '../../contracts/src/ops-options.js'
import type { Context } from './context.js'
import { internalMember } from './teams.js'
import { requireProject } from './permissions.js'
import { invalid, Problem } from './errors.js'
import { requireAi, type AiRuntime } from './ai-settings.js'
import { checkPrompt, fingerprint, sensitive } from './ai-text.js'
import { collectFacts } from './ai-facts.js'

import { permittedCommands } from './ai-commands.js'
export const searchFields: Partial<Record<AiField, string[]>> = {
  SUMMARY: ['summary'],
  STATUS: ['status', 'statusCategory'],
  DUE_DATE: ['due'],
  POINTS: ['points'],
}

async function issueTypes(tx: Tx, project: string, chosen?: string[]) {
  const ids = chosen?.map((v) => v.toLowerCase())
  const rows = await tx
    .selectFrom('scheme_bindings as b')
    .innerJoin('issue_types as t', 't.id', 'b.type_id')
    .innerJoin('workflow_versions as w', 'w.id', 'b.workflow_version_id')
    .where('b.active', '=', true)
    .where('t.active', '=', true)
    .where('w.state', '=', 'PUBLISHED')
    .where('b.project_id', '=', project)
    .where('t.code', 'not in', operationalTypes)
    .$if(!!ids, (q) => q.where('t.id', 'in', ids!))
    .select([
      't.id',
      't.code',
      't.name',
      't.name_en',
      't.level',
      't.parent_levels',
      'b.scheme_version_id',
      'b.workflow_version_id',
    ])
    .orderBy('t.position')
    .orderBy('t.id')
    .limit(51)
    .execute()
  const allowed = rows.filter((r) => ![r.code, r.name, r.name_en].some(sensitive))
  if (!allowed.length || (ids && allowed.length !== ids.length) || allowed.length > 50)
    invalid('targets.type_ids', 'UNAVAILABLE')
  return allowed.map((r, index) => ({ ...r, ref: 'T' + (index + 1) }))
}

export async function aiContext(tx: Tx, ctx: Context, runtime: AiRuntime, input: AiRequest, asOf: Date) {
  internalMember(ctx)
  checkPrompt(input)
  const active = await requireAi(tx, ctx, runtime)
  const { policy } = active
  const projectId = input.targets.project_id.toLowerCase()
  if (!policy.project_ids.includes(projectId)) throw new Problem('NOT_FOUND')
  const grant = await requireProject(tx, ctx, projectId)
  if (grant.archived_at || grant.role === 'guest') throw new Problem('FORBIDDEN')
  const project = await tx
    .selectFrom('projects')
    .where('id', '=', projectId)
    .select(['id', 'key', 'kind', 'version'])
    .executeTakeFirstOrThrow()
  const commands: AiCommand[] =
    input.mode === 'AGENT' ? input.commands : input.mode === 'NOTES' ? ['CREATE'] : []
  const budget = input.mode === 'AGENT' ? input.budget : policy.max_actions
  if (budget > policy.max_actions) invalid('budget', 'LIMIT')
  const available = permittedCommands(policy, project.kind, grant.permissions)
  if (commands.some((c) => !available.includes(c))) throw new Problem('FORBIDDEN')
  const fields = policy.field_types
  if (input.mode === 'EDITOR' && !fields.includes(input.field)) throw new Problem('FORBIDDEN')
  if (input.mode === 'SEARCH' && !fields.some((f) => searchFields[f])) throw new Problem('FORBIDDEN')
  const types = commands.includes('CREATE')
    ? await issueTypes(tx, project.id, input.mode === 'NOTES' ? input.targets.type_ids : undefined)
    : []
  const restricted = policy.allow_restricted && grant.permissions.includes('ai.restricted')
  const original = input.mode === 'EDITOR' ? input.targets.source : undefined
  const ids = original
    ? [original.id.toLowerCase()]
    : 'issue_ids' in input.targets
      ? input.targets.issue_ids.map((s) => s.toLowerCase())
      : []
  const { sources, evidence, warnings } = ids.length
    ? await collectFacts(tx, ctx, projectId, ids, original ? [] : fields, restricted, asOf)
    : { sources: [], evidence: [], warnings: [] }
  if (input.mode === 'AGENT') {
    if (commands.includes('LINK') && ids.length < 2) invalid('targets.issue_ids', 'NEEDS_PAIR')
    // Never propose copying protected content into another audience or a new
    // record that would inherit a more permissive project default.
    if (
      new Set(sources.map((s) => s.level)).size > 1 ||
      (sources.some((s) => s.level) && commands.includes('CREATE'))
    )
      throw new Problem('FORBIDDEN')
  }
  if (original && sources[0]?.issue.version !== original.version) throw new Problem('STALE_VERSION')
  if (ids.length && !original && !evidence.length) warnings.push('NO_SOURCES')
  if (Buffer.byteLength(JSON.stringify(evidence)) > 200000) invalid('targets.issue_ids', 'TOO_MUCH_CONTEXT')
  const language = ctx.locale.startsWith('en') ? 'en' : 'ru'
  const sourceHash = fingerprint({
    input,
    project,
    version: active.version,
    types,
    sources,
    evidence,
    warnings,
    language,
  })
  return {
    input,
    active,
    policy,
    project,
    commands,
    fields,
    types,
    budget,
    sources,
    evidence,
    warnings,
    language,
    sourceHash,
  }
}
export type AiContext = Awaited<ReturnType<typeof aiContext>>
