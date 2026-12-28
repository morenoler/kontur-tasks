import type { ApiFieldError } from '../../contracts/src/client.js'

export const httpCodes = {
  BAD_REQUEST: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  FEATURE_DISABLED: 403,
  QUOTA_EXCEEDED: 409,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  FORM_CHANGED: 409,
  WORKFLOW_CHANGED: 409,
  CONFIG_MIGRATING: 409,
  KEY_REUSED: 409,
  CURSOR_INVALID: 409,
  IN_PROGRESS: 409,
  LAST_OWNER: 409,
  ALREADY_MEMBER: 409,
  PROJECT_KEY_TAKEN: 409,
  LINK_EXPIRED: 410,
  STALE_VERSION: 412,
  PAYLOAD_TOO_LARGE: 413,
  VALIDATION_ERROR: 422,
  PRECONDITION_REQUIRED: 428,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  DEPENDENCY_UNAVAILABLE: 503,
} as const
const messages: Record<keyof typeof httpCodes, [string, string]> = {
  BAD_REQUEST: ['Некорректный запрос', 'Invalid request'],
  UNAUTHENTICATED: ['Войдите в систему или проверьте данные для входа', 'Sign in or check your credentials'],
  FORBIDDEN: ['Недостаточно прав для этого действия', 'This action is not permitted'],
  FEATURE_DISABLED: [
    'Модуль отключён в профиле организации',
    'This module is disabled for this organization',
  ],
  QUOTA_EXCEEDED: ['Достигнут лимит организации', 'The organization quota has been reached'],
  NOT_FOUND: ['Объект не найден', 'Object not found'],
  METHOD_NOT_ALLOWED: ['Метод не поддерживается', 'Unsupported method'],
  FORM_CHANGED: [
    'Форма изменилась. Обновите её перед отправкой.',
    'This form changed. Refresh it before submitting.',
  ],
  WORKFLOW_CHANGED: ['Обновите список переходов', 'Refresh the available transitions'],
  CONFIG_MIGRATING: [
    'Идёт переключение схемы. Повторите через несколько секунд.',
    'The workflow is switching. Try again shortly.',
  ],
  CONFLICT: ['Состояние объекта изменилось', 'The object state has changed'],
  KEY_REUSED: ['Ключ уже использован для другой команды', 'The key belongs to a different command'],
  CURSOR_INVALID: [
    'Обновите список и начните с первой страницы',
    'Refresh the list and restart from the first page',
  ],
  IN_PROGRESS: ['Команда ещё выполняется', 'The command is in progress'],
  ALREADY_MEMBER: [
    'Этот адрес уже связан с организацией',
    'This address is already associated with the organization',
  ],
  LAST_OWNER: ['Назначьте другого владельца перед этим действием', 'Assign another owner before this action'],
  PROJECT_KEY_TAKEN: ['Ключ проекта уже занят', 'This project key is already taken'],
  LINK_EXPIRED: ['Запросите новую ссылку', 'Request a new link'],
  STALE_VERSION: [
    'Запись изменилась. Сравните изменения перед повторной отправкой',
    'Record changed. Compare changes before resubmitting',
  ],
  PAYLOAD_TOO_LARGE: ['Превышен размер запроса', 'Request size limit exceeded'],
  VALIDATION_ERROR: ['Проверьте значения полей', 'Check the field values'],
  PRECONDITION_REQUIRED: [
    'Укажите версию записи и ключ повтора команды',
    'Send the record version and idempotency key',
  ],
  RATE_LIMITED: ['Слишком много попыток. Попробуйте позже', 'Too many attempts. Try later'],
  INTERNAL_ERROR: ['Не удалось обработать запрос', 'Unable to process the request'],
  DEPENDENCY_UNAVAILABLE: ['Сервис временно недоступен', 'Service temporarily unavailable'],
}
export class Problem extends Error {
  readonly status: number
  constructor(
    readonly code: keyof typeof httpCodes,
    readonly errors?: ApiFieldError[],
    readonly retry?: number,
  ) {
    super(code)
    this.status = httpCodes[code]
  }
  toResponse(traceId: string, en: boolean) {
    return {
      code: this.code,
      message: messages[this.code][en ? 1 : 0],
      trace_id: traceId,
      errors: this.errors,
    }
  }
}
export function invalid(field: string, code = 'INVALID'): never {
  throw new Problem('VALIDATION_ERROR', [{ field, code }])
}
export function checkVersion(current: string | number, expected?: number) {
  if (expected === undefined) throw new Problem('PRECONDITION_REQUIRED')
  if (Number(current) !== expected) throw new Problem('STALE_VERSION')
}
