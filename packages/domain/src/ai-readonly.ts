import { randomUUID } from 'node:crypto'
import type { Tx } from '../../db/src/index.js'
import type { AiAction } from '../../contracts/src/ai-model.js'
import type { Context } from './context.js'
import { prepareSearch } from './search.js'
import { searchFields, type AiContext } from './ai-context.js'
import { formats, type ModelQuery, type ModelDraft } from './ai-format.js'
import { safeSuggestion } from './ai-text.js'
import { invalid } from './errors.js'

export function translateQuery(c: AiContext, input: ModelQuery): Extract<AiAction, { kind: 'QUERY' }> {
  const allowed = c.fields.flatMap((f) => searchFields[f] ?? [])
  const conditions = input.conditions.map(({ field, operator, value }) => {
    if (!allowed.includes(field)) invalid('conditions')
    const base = field + ' ' + operator
    if (operator === 'IS EMPTY' || operator === 'IS NOT EMPTY') {
      if (value) invalid('conditions')
      return base
    }
    if (!value) invalid('conditions')
    if (field === 'points') {
      if (!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(value)) invalid('conditions')
      return base + ' ' + value
    }
    if (field === 'statusCategory' && !['TODO', 'IN_PROGRESS', 'DONE'].includes(value)) invalid('conditions')
    if (field === 'due' && !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid('conditions')
    return base + ' ' + JSON.stringify(value)
  })
  const project = 'project = ' + c.project.key
  const jql = project + ' AND (' + conditions.join(' ' + input.join + ' ') + ')'
  return {
    id: randomUUID(),
    kind: 'QUERY',
    jql,
    conditions: [project, ...conditions],
    ambiguities: input.ambiguities,
  }
}

function summary(c: AiContext, answer: ModelDraft, warnings: string[]): AiAction {
  const citations: string[] = []
  const lines: string[] = []
  for (const { ref, quote } of answer.selections) {
    const fact = c.evidence.find((e) => e.ref === ref)
    if (!fact || !fact.value.includes(quote) || !safeSuggestion(quote) || citations.includes(ref))
      invalid('citations')
    // A metric is never paraphrased or calculated by a model. Preserve units.
    if (fact.field === 'METRICS' && quote !== fact.value) invalid('citations')
    citations.push(ref)
    lines.push(fact.issue_key + ' · ' + quote + ' [' + ref + ']')
  }
  if (
    answer.insufficient ||
    !lines.length ||
    c.sources.some((s) => !c.evidence.some((e) => e.issue_id === s.issue.id && citations.includes(e.ref)))
  ) {
    warnings.push('INSUFFICIENT_DATA')
    lines.push(
      c.language === 'en'
        ? 'Not enough evidence for a full summary.'
        : 'Недостаточно данных для полной сводки.',
    )
  }
  return { id: randomUUID(), kind: 'DRAFT', citations, text: lines.join('\n') }
}

export async function readOnlyActions(
  tx: Tx,
  ctx: Context,
  c: AiContext,
  answer: unknown,
  warnings: string[],
): Promise<AiAction[]> {
  const { input } = c
  if (input.mode === 'EDITOR') {
    const { variants } = formats.EDITOR.parse(answer)
    if (input.field === 'SUMMARY' && variants.some((v) => [...v].length > 255)) invalid('variants')
    return [...new Set(variants)].map((text) => ({
      id: randomUUID(),
      kind: 'INSERT',
      text,
      operation: input.operation,
    }))
  }
  if (input.mode === 'SUMMARY') return [summary(c, formats.SUMMARY.parse(answer), warnings)]
  if (input.mode !== 'SEARCH') invalid('mode')
  const action = translateQuery(c, formats.SEARCH.parse(answer))
  await prepareSearch(tx, ctx, action.jql)
  return [action]
}
