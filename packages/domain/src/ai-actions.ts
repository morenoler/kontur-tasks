import { writableFields } from './ai-commands.js'
import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Tx } from '../../db/src/index.js'
import type { AiAction, AiValues, AiReference } from '../../contracts/src/ai-model.js'
import type { Context } from './context.js'
import { invalid, Problem } from './errors.js'
import { screenFields } from './issue-fields.js'
import { issueVisible } from './permissions.js'
import { sensitive } from './ai-text.js'
import { type AiContext } from './ai-context.js'
import { formats, type ModelChange } from './ai-format.js'

async function similarIssues(tx: Tx, ctx: Context, project: string, summary: string): Promise<AiReference[]> {
  const words = [...new Set(summary.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? [])]
    .sort((a, b) => b.length - a.length)
    .slice(0, 4)
  const rank = words.length
    ? sql<number>`(${sql.join(
        words.map((w) => sql`(strpos(lower(i.summary),${w})>0)::int`),
        sql`+`,
      )})`
    : sql<number>`0`
  const found = await tx
    .selectFrom('issues as i')
    .where(issueVisible(ctx))
    .where('i.project_id', '=', project)
    .where(sql<boolean>`(lower(i.summary)=lower(${summary}) or ${rank}>0)`)
    .select(['i.id', 'i.key', 'i.summary', sql<number>`i.version::float8`.as('version')])
    .orderBy(sql`lower(i.summary)=lower(${summary})`, 'desc')
    .orderBy(rank, 'desc')
    .orderBy('i.id')
    .limit(3)
    .execute()
  return found.filter((r) => !sensitive(r.summary))
}

// Similar tasks are a local convenience for the reviewer. Their text never
// enters the prompt and their visibility is checked on every review/replay.
export async function validateSimilar(tx: Tx, ctx: Context, actions: AiAction[]) {
  const previous = new Map(
    actions.flatMap((a) => (a.kind === 'CREATE' ? a.similar : [])).map((r) => [r.id, r.version]),
  )
  if (!previous.size) return
  const current = await tx
    .selectFrom('issues as i')
    .where(issueVisible(ctx))
    .where('i.id', 'in', [...previous.keys()])
    .select(['i.id', 'i.version'])
    .execute()
  if (current.length !== previous.size) throw new Problem('NOT_FOUND')
  if (current.some((i) => previous.get(i.id) !== Number(i.version))) throw new Problem('STALE_VERSION')
}

function resolveSource(c: AiContext, ref: string) {
  const source = c.sources.find((s) => s.ref === ref)
  if (!source) invalid('issue', 'UNAVAILABLE')
  return source
}
function keys(fields: AiValues) {
  return Object.keys(fields) as (keyof AiValues)[]
}

async function newTask(
  tx: Tx,
  ctx: Context,
  c: AiContext,
  command: Extract<ModelChange, { kind: 'CREATE' }>,
  parents: Map<string, number>,
): Promise<AiAction> {
  const type = c.types.find((t) => t.ref === command.type_ref)
  if (!type || parents.has(command.ref)) invalid('type_ref')
  const { fields, ref, parent_ref } = command
  if (keys(fields).some((k) => !c.fields.includes(writableFields[k]))) invalid('fields')
  if (parent_ref) {
    const level = parents.get(parent_ref)
    if (level === undefined || level <= type.level || !type.parent_levels.includes(level))
      invalid('parent_ref')
  } else if (type.level === -1) invalid('parent_ref')
  parents.set(ref, type.level)
  const screen = await screenFields(tx, ctx, { project_id: c.project.id, type_id: type.id }, 'CREATE')
  const missing = screen.filter((f) => f.required && f.value === null).map((f) => f.name)
  const similar = await similarIssues(tx, ctx, c.project.id, fields.summary)
  return {
    id: randomUUID(),
    kind: 'CREATE',
    ref,
    parent_ref,
    type_id: type.id,
    type_name: c.language === 'en' ? type.name_en : type.name,
    after: fields,
    missing: [...new Set([...command.missing, ...missing])],
    similar,
  }
}

export async function proposedActions(
  tx: Tx,
  ctx: Context,
  c: AiContext,
  output: unknown,
): Promise<AiAction[]> {
  const { actions } = (c.input.mode === 'NOTES' ? formats.NOTES : formats.AGENT).parse(output)
  if (actions.length > c.budget) invalid('budget')
  const diff: AiAction[] = []
  const parents = new Map<string, number>()
  const edits = new Set<string>()
  for (const command of actions) {
    if (!c.commands.includes(command.kind)) invalid('commands')
    if (command.kind === 'CREATE') {
      diff.push(await newTask(tx, ctx, c, command, parents))
      continue
    }
    const { issue, before, editable } = resolveSource(c, command.issue)
    const id = randomUUID()
    switch (command.kind) {
      case 'COMMENT':
        diff.push({ id, kind: 'COMMENT', issue, body: command.body })
        break
      case 'LINK': {
        const target = resolveSource(c, command.target).issue
        if (issue.id === target.id) invalid('target')
        diff.push({ id, kind: 'LINK', issue, target, relation: command.relation })
        break
      }
      case 'UPDATE': {
        const changed = keys(command.fields)
        if (edits.has(issue.id) || changed.some((k) => !editable.includes(writableFields[k])))
          invalid('fields')
        edits.add(issue.id)
        const old = Object.fromEntries(changed.map((k) => [k, before[k]]))
        diff.push({ id, kind: 'UPDATE', issue, before: old, after: command.fields })
      }
    }
  }
  return diff
}
