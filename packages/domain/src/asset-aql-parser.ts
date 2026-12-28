import { invalid } from './errors.js'

export type AqlOp = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'IN' | 'EMPTY'
export type AqlLiteral = { kind: 'string' | 'uuid' | 'date' | 'boolean' | 'number'; raw: string }
export type AqlTerm = { op: AqlOp; field: string; values: AqlLiteral[] }
export type AqlNode = AqlTerm | { op: 'NOT'; item: AqlNode } | { op: 'AND' | 'OR'; items: AqlNode[] }

const syntax = (): never => invalid('aql', 'INVALID_SYNTAX')
function lex(input: string) {
  if (input.length > 8192) invalid('aql', 'TOO_COMPLEX')
  const token =
    /\s+|"(?:[^"\\]|\\.)*"|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b|[0-9]{4}-[0-9]{2}-[0-9]{2}\b|-?\d+(?:\.\d+)?\b|[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)?|!=|<=|>=|[=<>(),]/iy
  const result: string[] = []
  while (token.lastIndex < input.length) {
    const raw = token.exec(input)?.[0]
    if (!raw) return syntax()
    if (raw.trim()) result.push(raw)
    if (result.length > 256) invalid('aql', 'TOO_COMPLEX')
  }
  return result
}
function literal(raw: string): AqlLiteral {
  if (raw.startsWith('"')) {
    let decoded: string
    try {
      decoded = JSON.parse(raw) as string
    } catch {
      return syntax()
    }
    if (/[\0\p{Surrogate}]/u.test(decoded)) return syntax()
    return { kind: 'string', raw: decoded }
  }
  if (/^(true|false)$/i.test(raw)) return { kind: 'boolean', raw: raw.toLowerCase() }
  if (/^\d{4}-\d\d-\d\d$/.test(raw)) return { kind: 'date', raw }
  if (raw.length === 36 && raw[8] === '-') return { kind: 'uuid', raw }
  if (/^-?\d+(?:\.\d+)?$/.test(raw)) return { kind: 'number', raw }
  return syntax()
}

export function parseAql(input: string): AqlNode {
  const tokens = lex(input)
  let index = 0
  function take() {
    return tokens[index++] ?? syntax()
  }
  function accept(expected: string) {
    if (tokens[index]?.toUpperCase() !== expected) return false
    index++
    return true
  }
  function term(): AqlTerm {
    const field = take()
    if (!/^(?:type|status|owner|linked|attr\.[A-Za-z][A-Za-z0-9_]{0,62})$/.test(field))
      invalid('aql', 'UNKNOWN_FIELD')
    const op = take().toUpperCase()
    if (op === 'IS' && accept('EMPTY')) return { field, op: 'EMPTY', values: [] }
    if (op === 'IN' && accept('(')) {
      const values = [literal(take())]
      while (accept(',')) values.push(literal(take()))
      if (!accept(')')) return syntax()
      return { field, op, values }
    }
    if (op === '=' || op === '!=' || op === '<' || op === '>' || op === '<=' || op === '>=')
      return { op, field, values: [literal(take())] }
    return syntax()
  }
  function unary(depth: number): AqlNode {
    if (depth > 16) invalid('aql', 'TOO_COMPLEX')
    if (accept('NOT')) return { op: 'NOT', item: unary(depth + 1) }
    if (!accept('(')) return term()
    const expr = group('OR', depth + 1)
    if (!accept(')')) return syntax()
    return expr
  }
  function group(op: 'AND' | 'OR', depth: number): AqlNode {
    const child = (): AqlNode => (op === 'OR' ? group('AND', depth) : unary(depth))
    const items = [child()]
    while (accept(op)) items.push(child())
    return items.length === 1 ? items[0]! : { op, items }
  }
  const parsed = group('OR', 0)
  if (index !== tokens.length) return syntax()
  return parsed
}
