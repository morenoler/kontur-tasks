export interface ApiFieldError {
  field: string
  code: string
  message?: string
  position?: number
  expected?: string
}

export interface ApiProblem {
  code: string
  message: string
  errors?: ApiFieldError[]
  trace_id?: string
}

export class ApiError extends Error {
  readonly code: string
  readonly errors: ApiFieldError[]
  readonly trace_id?: string

  constructor(
    readonly status: number,
    problem: ApiProblem,
  ) {
    super(problem.message)
    this.name = 'ApiError'
    this.code = problem.code
    this.errors = problem.errors ?? []
    this.trace_id = problem.trace_id
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  version?: number
  csrfToken?: string
  idempotencyKey?: string
  signal?: AbortSignal
  headers?: Record<string, string>
}

export async function request<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  if (!path.startsWith('/api/v1/') && !path.startsWith('/health/')) {
    throw new TypeError('Expected an API path on the current origin')
  }
  const method = opts.method ?? 'GET'
  const headers = new Headers({ Accept: 'application/json', ...opts.headers })
  if (opts.version !== undefined) headers.set('If-Match', '"' + opts.version + '"')
  if (method !== 'GET') {
    headers.set('Idempotency-Key', opts.idempotencyKey ?? crypto.randomUUID())
    if (opts.csrfToken) headers.set('X-CSRF-Token', opts.csrfToken)
  }
  const form = opts.body instanceof FormData
  const binary = opts.body instanceof Blob
  if (opts.body !== undefined && !form)
    headers.set('Content-Type', binary ? 'application/octet-stream' : 'application/json')
  const response = await fetch(path, {
    method,
    headers,
    signal: opts.signal,
    // Keep Origin on same-site writes even when the document suppresses external referrers.
    mode: 'same-origin',
    referrerPolicy: 'origin',
    credentials: 'same-origin',
    body: form || binary ? (opts.body as FormData | Blob) : JSON.stringify(opts.body),
    cache: 'no-store',
    redirect: 'error',
  })
  if (
    response.ok &&
    /^attachment\b/i.test(response.headers.get('content-disposition') ?? '') &&
    !/^text\/csv/i.test(response.headers.get('content-type') ?? '')
  )
    return (await response.blob()) as T
  if (response.ok && /^application\/octet-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? ''))
    return (await response.blob()) as T
  const raw = await response.text()
  if (response.ok && /^text\/csv(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) return raw as T
  let data: unknown
  if (raw) {
    try {
      data = JSON.parse(raw)
    } catch {
      throw new ApiError(response.status, {
        code: 'INVALID_RESPONSE',
        message: 'Сервер вернул некорректный ответ',
      })
    }
  }
  if (!response.ok) {
    const problem = data as Partial<ApiProblem> | undefined
    throw new ApiError(response.status, {
      code: problem?.code ?? 'HTTP_ERROR',
      message: problem?.message ?? 'Запрос не выполнен',
      errors: problem?.errors,
      trace_id: problem?.trace_id,
    })
  }
  return data as T
}

export const client = { request }
export interface Page<T> {
  data: T[]
  next_cursor: string | null
  has_more: boolean
}
