import { Problem } from './errors.js'
import { eventInstant, workDate } from './time.js'

export const jqlFields = [
  'project',
  'issue',
  'summary',
  'type',
  'status',
  'statusCategory',
  'assignee',
  'reporter',
  'priority',
  'resolution',
  'parent',
  'due',
  'created',
  'updated',
] as const
export const searchFields = [...jqlFields, 'id', 'key'] as const
export type Field = (typeof jqlFields)[number]
export type SearchField = (typeof searchFields)[number]
export type Direction = 'ASC' | 'DESC'
export type Sort = { field: Field; direction: Direction }
export type Comparison = '=' | '!=' | '<' | '<=' | '>' | '>=' | '~'
export type Value = { kind: 'text' | 'uuid' | 'currentUser' | 'startOfDay'; text: string; position: number }
export type Condition = {
  kind: 'condition'
  field: Field
  position: number
} & ({ operator: Comparison; value: Value } | { operator: 'IS EMPTY' | 'IS NOT EMPTY'; value?: never })
export type Expression = Condition | { kind: 'and' | 'or'; children: Expression[] }
export type Query = { where: Expression; order: Sort[] }

const issueKey = /^[a-z][a-z0-9]{1,9}-[1-9][0-9]*$/i
const projectKey = /^[a-z][a-z0-9]{1,9}$/i
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const fieldMap = new Map(jqlFields.map((field) => [field.toLowerCase(), field]))
const limits = { length: 8192, depth: 16, conditions: 100 } as const
type Diagnostic = 'JQL_SYNTAX' | 'JQL_VALUE' | 'JQL_LIMIT'

export function jqlError(
  position: number,
  expected: string,
  message: string,
  code: Diagnostic = 'JQL_SYNTAX',
): never {
  const details = { field: 'jql', code, position, expected, message }
  throw new Problem('VALIDATION_ERROR', [details])
}

export function quickJql(text: string): string {
  const value = text.trim()
  if (!value) return 'issue IS NOT EMPTY'
  return issueKey.test(value) ? 'issue = ' + value.toUpperCase() : 'summary ~ ' + JSON.stringify(value)
}

type Token = { kind: 'word' | 'string' | 'symbol' | 'end'; text: string; position: number }

function tokenize(source: string): Token[] {
  // Positions and the length limit both count Unicode code points.
  if (typeof source !== 'string') jqlError(1, 'JQL', 'Укажите текст запроса.')
  const input = Array.from(source.slice(0, limits.length * 2 + 1))
  if (input.length > limits.length)
    jqlError(limits.length + 1, 'EOF', 'Превышен лимит в 8192 символа.', 'JQL_LIMIT')
  const result: Token[] = []
  let i = 0
  while (i < input.length) {
    const start = i
    const position = i + 1
    const char = input[i++]!
    if (/\s/u.test(char)) continue
    if (/[a-z]/i.test(char)) {
      while (i < input.length && /[a-z0-9_-]/i.test(input[i]!)) i++
      result.push({ kind: 'word', text: input.slice(start, i).join(''), position })
      continue
    }
    if (char === '"') {
      while (i < input.length && input[i] !== '"') {
        i += input[i] === '\\' ? 2 : 1
      }
      if (i >= input.length) jqlError(input.length + 1, '"', 'Закройте строку двойной кавычкой.')
      let text: string
      try {
        text = JSON.parse(input.slice(start, ++i).join(''))
      } catch {
        jqlError(position, 'JSON string', 'Проверьте экранирование символов в строке.')
      }
      if (text.includes('\0') || /[\uD800-\uDFFF]/u.test(text))
        jqlError(position, 'Unicode', 'В строке недопустимый символ.', 'JQL_VALUE')
      result.push({ kind: 'string', text, position })
      continue
    }
    if ('!<>'.includes(char) && input[i] === '=') {
      i++
      result.push({ kind: 'symbol', text: char + '=', position })
    } else if ('(),=<>~'.includes(char)) {
      result.push({ kind: 'symbol', text: char, position })
    } else {
      jqlError(
        position,
        'identifier or JSON string',
        'Проверьте символ. Даты и UUID заключайте в двойные кавычки.',
      )
    }
  }
  result.push({ kind: 'end', text: '', position: input.length + 1 })
  return result
}

function literal(field: Field, token: Token): Value {
  const { text, position } = token
  const result: Value = { kind: 'text', text, position }
  const bad = (expected: string, reason: string): never => jqlError(position, expected, reason, 'JQL_VALUE')
  if (uuid.test(text) && token.kind !== 'string') bad('"uuid"', 'Заключите UUID в двойные кавычки.')
  if (field === 'summary') return result
  if (field === 'assignee' || field === 'reporter') {
    if (!uuid.test(text))
      bad('"uuid" or currentUser()', 'Укажите пользователя по UUID или используйте currentUser().')
    return { ...result, kind: 'uuid', text: text.toLowerCase() }
  }
  if (field === 'due' || field === 'created' || field === 'updated') {
    try {
      return { ...result, text: field === 'due' ? workDate(text) : eventInstant(text) }
    } catch {
      return bad(
        field === 'due' ? 'YYYY-MM-DD' : 'RFC 3339',
        field === 'due'
          ? 'Укажите существующую календарную дату.'
          : 'Укажите момент времени с часовым поясом.',
      )
    }
  }
  if (field === 'statusCategory') {
    if (!['TODO', 'IN_PROGRESS', 'DONE'].includes(text.toUpperCase()))
      bad('TODO | IN_PROGRESS | DONE', 'Неизвестная категория статуса.')
    return { ...result, text: text.toUpperCase() }
  }
  if (field === 'project') {
    if (!projectKey.test(text)) bad('project key', 'Укажите ключ проекта.')
    return { ...result, text: text.toUpperCase() }
  }
  if (field === 'issue' || field === 'parent') {
    if (field === 'parent' && uuid.test(text)) return { ...result, kind: 'uuid', text: text.toLowerCase() }
    if (!issueKey.test(text)) bad('issue key', 'Укажите ключ задачи, например SHOP-42.')
    return { ...result, text: text.toUpperCase() }
  }
  if (!text.trim()) bad('name or code', 'Нужно непустое имя, код или UUID.')
  return uuid.test(text) ? { ...result, kind: 'uuid', text: text.toLowerCase() } : result
}

class Parser {
  private cursor = 0
  private count = 0

  constructor(private readonly tokens: Token[]) {}

  private get current() {
    return this.tokens[this.cursor]!
  }

  private take(text: string): boolean {
    const token = this.current
    if (token.kind === 'string' || token.text.toUpperCase() !== text) return false
    this.cursor++
    return true
  }

  private expect(text: string): void {
    if (!this.take(text)) jqlError(this.current.position, text, 'Ожидался другой токен.')
  }

  private field(): Field {
    const token = this.current
    const field = token.kind === 'word' && fieldMap.get(token.text.toLowerCase())
    if (!field) jqlError(token.position, 'field', 'Укажите доступное поле поиска.')
    this.cursor++
    return field
  }

  private value(field: Field): Value {
    const token = this.current
    if (token.kind !== 'word' && token.kind !== 'string') {
      jqlError(token.position, 'value', 'После оператора требуется значение.')
    }
    this.cursor++
    if (token.kind === 'word' && this.take('(')) {
      const fn = token.text.toLowerCase()
      const user = fn === 'currentuser' && (field === 'assignee' || field === 'reporter')
      const date = fn === 'startofday' && ['due', 'created', 'updated'].includes(field)
      if (!user && !date)
        jqlError(token.position, 'compatible value', 'Функция не поддерживается для этого поля.', 'JQL_VALUE')
      this.expect(')')
      return { kind: user ? 'currentUser' : 'startOfDay', text: fn, position: token.position }
    }
    return literal(field, token)
  }

  private factor(depth: number): Expression {
    const position = this.current.position
    if (this.take('(')) {
      if (depth >= limits.depth)
        jqlError(position, 'field', 'Допустимо не более 16 уровней вложенности.', 'JQL_LIMIT')
      const nested = this.sequence('or', depth + 1)
      this.expect(')')
      return nested
    }
    if (++this.count > limits.conditions)
      jqlError(position, 'EOF', 'Допустимо не более 100 условий.', 'JQL_LIMIT')
    const field = this.field()
    if (this.take('IS')) {
      const negative = this.take('NOT')
      this.expect('EMPTY')
      return { kind: 'condition', position, field, operator: negative ? 'IS NOT EMPTY' : 'IS EMPTY' }
    }
    const token = this.current
    const operator = token.text
    if (token.kind !== 'symbol' || !['=', '!=', '~', '>', '<', '>=', '<='].includes(operator)) {
      jqlError(
        token.position,
        'comparison or IS [NOT] EMPTY',
        'Ожидался оператор сравнения или проверка пустого поля.',
      )
    }
    this.cursor++
    if (operator === '~' && field !== 'summary') {
      jqlError(token.position, 'text field', 'Поиск подстроки доступен для summary.', 'JQL_VALUE')
    }
    if (/^[<>]/.test(operator) && !['due', 'created', 'updated', 'priority'].includes(field)) {
      jqlError(token.position, '= or !=', 'Упорядоченное сравнение недоступно для этого поля.', 'JQL_VALUE')
    }
    return { kind: 'condition', position, field, operator: operator as Comparison, value: this.value(field) }
  }

  private sequence(kind: 'and' | 'or', depth: number): Expression {
    const child = () => (kind === 'or' ? this.sequence('and', depth) : this.factor(depth))
    const children = [child()]
    while (this.take(kind.toUpperCase())) children.push(child())
    return children.length === 1 ? children[0]! : { kind, children }
  }

  parse(): Query {
    const where = this.sequence('or', 0)
    const order: Sort[] = []
    if (this.take('ORDER')) {
      this.expect('BY')
      do {
        const field = this.field()
        const direction = this.take('DESC') ? 'DESC' : 'ASC'
        if (direction === 'ASC') this.take('ASC')
        // Later appearances cannot refine the order already established by the first occurrence.
        if (!order.some((sort) => sort.field === field)) order.push({ field, direction })
      } while (this.take(','))
    }
    if (this.current.kind !== 'end')
      jqlError(this.current.position, 'EOF', 'Проверьте выражение после последнего условия.')
    if (!order.length) order.push({ field: 'updated', direction: 'DESC' })
    return { where, order }
  }
}

export function parseJql(source: string): Query {
  const input =
    typeof source === 'string' && source.length <= limits.length && issueKey.test(source.trim())
      ? quickJql(source)
      : source
  return new Parser(tokenize(input)).parse()
}
