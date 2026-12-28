import { scimContent, scimError } from '../packages/contracts/src/scim.js'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { acceptsPersonalToken, personalScope } from '../packages/contracts/src/integration-auth.js'
import { catalogKind } from '../packages/contracts/src/dictionaries.js'
import openapiTS, { astToString } from 'openapi-typescript'
import {
  operations,
  hasCommandKey,
  errorSchema,
  successStatus,
  type Operation,
} from '../packages/contracts/src/catalog.js'

function schema(value: z.ZodType, io: 'input' | 'output' = 'output') {
  const output = z.toJSONSchema(value, { target: 'draft-2020-12', io })
  delete output.$schema
  return output
}
const json = 'application/json'
const descriptions: Record<number, string> = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  204: 'No Content',
  400: 'Bad request',
  401: 'Unauthenticated',
  403: 'Forbidden',
  404: 'Not found',
  409: 'Conflict',
  410: 'Expired',
  412: 'Stale version',
  413: 'Payload too large',
  422: 'Validation error',
  428: 'Precondition required',
  429: 'Rate limited',
  500: 'Internal error',
  503: 'Unavailable',
}
export function generateSpec() {
  const paths: Record<string, Record<string, unknown>> = {}
  const ids = new Set<string>()
  for (const op of operations) {
    const path = (paths[op.path] ??= {})
    const method = op.method.toLowerCase()
    if (ids.has(op.id) || path[method]) throw new Error('Duplicate operation: ' + op.id)
    ids.add(op.id)
    path[method] = operationDoc(op)
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Контур задач',
      version: '1.0.0',
      description:
        'Даты работы передаются без зоны. События содержат время RFC 3339. Версия ресурса дублируется в ETag.',
    },
    servers: [{ url: '/' }],
    paths,
    components: {
      schemas: { Problem: schema(errorSchema), ScimError: schema(scimError) },
      securitySchemes: {
        session: { type: 'apiKey', in: 'cookie', name: 'kontur_session' },
        formToken: { type: 'apiKey', in: 'header', name: 'X-Form-Token' },
        formSession: { type: 'apiKey', in: 'cookie', name: 'kontur_form' },
        metrics: { type: 'http', scheme: 'bearer' },
        directoryToken: { type: 'http', scheme: 'bearer', description: 'SCIM 2.0' },
        personalToken: {
          type: 'http',
          scheme: 'bearer',
          description:
            'Токен одной организации. При входе по cookie требуются Origin и X-CSRF-Token для операций записи.',
        },
        hookSignature: {
          type: 'apiKey',
          in: 'header',
          name: 'X-Signature',
          description:
            'HMAC-SHA256 от X-Timestamp, точки и исходного тела запроса. Для GitHub, GitLab, Slack и Teams используются заголовки поставщика.',
        },
        githubSignature: { type: 'apiKey', in: 'header', name: 'X-Hub-Signature-256' },
        gitlabSignature: { type: 'apiKey', in: 'header', name: 'webhook-signature' },
        gitlabToken: { type: 'apiKey', in: 'header', name: 'X-Gitlab-Token' },
        teamsSignature: {
          type: 'apiKey',
          in: 'header',
          name: 'Authorization',
          description: 'HMAC и подпись Microsoft Teams исходных байтов тела запроса в Base64.',
        },
        slackSignature: { type: 'apiKey', in: 'header', name: 'X-Slack-Signature' },
      },
    },
  }
}

function operationDoc(op: Operation) {
  const ok = successStatus(op)
  const parameters: Record<string, unknown>[] = []
  for (const match of op.path.matchAll(/\{([a-z_]+)\}/g)) {
    const name = match[1]!
    parameters.push({
      name,
      in: 'path',
      required: true,
      schema: {
        type: 'string',
        ...(name === 'id' || name.endsWith('_id') ? { format: 'uuid' } : {}),
        ...(name === 'kind' && op.id.startsWith('catalog.') ? { enum: catalogKind.options } : {}),
      },
    })
  }
  if (op.query) {
    const query = schema(op.query, 'input')
    for (const [name, value] of Object.entries(query.properties ?? {})) {
      parameters.push({ name, in: 'query', required: query.required?.includes(name) ?? false, schema: value })
    }
  }
  function header(name: string, required = true) {
    parameters.push({ name, in: 'header', required, schema: { type: 'string' } })
  }
  if (op.scope === 'form') header('X-Form-Token', false)
  if (op.format === 'text/event-stream') header('Last-Event-ID', false)
  const scim = op.scope === 'scim'
  const media = scim ? scimContent : json
  const personal = acceptsPersonalToken(op)
  const hook = op.id === 'hook.receive'
  const channel = op.id === 'service.channelReceive' || op.id === 'ops.alerts'
  if (scim) {
    if (['PATCH', 'PUT', 'DELETE'].includes(op.method)) header('If-Match', false)
  } else if (channel) {
    if (op.id === 'ops.alerts') header('X-Connection-Id')
    header('X-Timestamp')
  } else if (hook) {
    for (const name of [
      'X-Timestamp',
      'X-Delivery-Id',
      'X-GitHub-Delivery',
      'X-GitHub-Event',
      'X-Gitlab-Event-UUID',
      'X-Gitlab-Event',
      'webhook-id',
      'webhook-timestamp',
      'X-Slack-Request-Timestamp',
    ])
      header(name, false)
  } else if (op.id === 'asset.snapshot') {
    header('Idempotency-Key')
  } else if (op.method !== 'GET') {
    header('Origin', !personal)
    if (op.scope !== 'public')
      header('X-CSRF-Token', !personal && op.scope !== 'optional_identity' && op.scope !== 'form')
    if (hasCommandKey(op)) header('Idempotency-Key')
    else if (op.read && op.accepted) header('Idempotency-Key', false)
    if (op.match) header('If-Match')
  }
  const responses: Record<string, unknown> = {}
  const examples = (status: number) =>
    Object.fromEntries(
      op.examples.flatMap((e, i) =>
        (e.status ?? ok) === status && e.result !== undefined
          ? [['case' + (i + 1), { value: e.result }]]
          : [],
      ),
    )
  const headers: Record<string, unknown> = { 'X-Request-Id': { schema: { type: 'string', format: 'uuid' } } }
  if (ok === 201) headers.Location = { schema: { type: 'string' } }
  if (op.response && (schema(op.response).properties?.version || (scim && op.path.includes('{id}'))))
    headers.ETag = { schema: { type: 'string' } }
  responses[ok] = {
    description: descriptions[ok],
    headers,
    ...(op.response
      ? { content: { [op.format ?? media]: { schema: schema(op.response), examples: examples(ok) } } }
      : {}),
  }
  if (hook)
    responses[200] = {
      description: 'Однократное подтверждение адреса Slack после проверки подписи',
      headers,
      content: {
        [json]: {
          schema: {
            type: 'object',
            properties: { challenge: { type: 'string' } },
            required: ['challenge'],
            additionalProperties: false,
          },
        },
      },
    }
  if (op.id === 'export.file') {
    const content = (responses[ok] as { content: Record<string, unknown> }).content
    for (const type of [
      'application/xml',
      'application/json',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ]) {
      content[type] = {
        schema:
          type === 'application/json'
            ? { type: 'array', items: { type: 'object', additionalProperties: true } }
            : { type: 'string', format: 'binary' },
      }
    }
  }
  if (op.accepted)
    responses[202] = { description: descriptions[202], content: { [json]: { schema: schema(op.accepted) } } }
  const errors = new Set([
    400,
    404,
    429,
    500,
    503,
    ...(op.scope !== 'public' ? [401, 403] : []),
    ...(op.method === 'GET' ? [] : [403, 409, 413, 422]),
    ...(op.query ? [409, 422] : []),
    ...(hasCommandKey(op) || (op.read && op.accepted) ? [428] : []),
    ...(op.match ? [412] : []),
    ...(op.errors ?? []),
    ...op.examples.map((e) => e.status ?? ok).filter((status) => status >= 400),
  ])
  if (scim) errors.delete(422)
  for (const status of [...errors].sort()) {
    responses[status] = {
      description: descriptions[status],
      ...([429, 503].includes(status) ? { headers: { 'Retry-After': { schema: { type: 'integer' } } } } : {}),
      content: {
        [media]: {
          schema: { $ref: scim ? '#/components/schemas/ScimError' : '#/components/schemas/Problem' },
          examples: examples(status),
        },
      },
    }
  }
  return {
    operationId: op.id,
    summary: op.summary,
    tags: [op.id.split('.')[0]],
    'x-scope': op.scope,
    'x-cases': op.examples,
    ...(personal ? { 'x-personal-scope': personalScope(op) } : {}),
    security: scim
      ? [{ directoryToken: [] }]
      : channel
        ? [{ hookSignature: [] }]
        : hook
          ? [
              { hookSignature: [] },
              { githubSignature: [] },
              { gitlabSignature: [] },
              { gitlabToken: [] },
              { slackSignature: [] },
              { teamsSignature: [] },
            ]
          : personal
            ? op.id === 'asset.snapshot'
              ? [{ personalToken: [] }]
              : [{ session: [] }, { personalToken: [] }]
            : op.scope === 'public'
              ? []
              : op.scope === 'metrics'
                ? [{ metrics: [] }]
                : op.scope === 'form'
                  ? [{ session: [] }, { formToken: [], ...(op.id === 'form.submit' && { formSession: [] }) }]
                  : op.scope === 'optional_identity'
                    ? [{}, { session: [] }]
                    : [{ session: [] }],
    parameters,
    ...(op.request
      ? {
          requestBody: {
            required: true,
            content: {
              [op.requestFormat ?? media]: {
                schema: op.requestFormat ? { type: 'string', format: 'binary' } : schema(op.request, 'input'),
                examples: Object.fromEntries(
                  op.examples.flatMap((e, i) =>
                    e.body === undefined ? [] : [['case' + (i + 1), { value: e.body }]],
                  ),
                ),
              },
            },
          },
        }
      : {}),
    responses,
  }
}

export async function publish(check = false) {
  const doc = generateSpec()
  const file = 'docs/api/openapi.json'
  const types = 'packages/contracts/src/generated/api.ts'
  const mapPath = 'packages/contracts/src/generated/routes.ts'
  const routes =
    '// Generated by pnpm openapi. Do not edit.\nexport const routes = ' +
    JSON.stringify(
      Object.fromEntries(
        operations
          .filter(
            (o) =>
              o.path.startsWith('/api/v1/') &&
              (!o.format || o.format === 'text/csv' || o.format === 'application/octet-stream'),
          )
          .map((o) => [o.id, [o.method, o.path]]),
      ),
      null,
      2,
    ) +
    ' as const\n'
  const source = JSON.stringify(doc, null, 2) + '\n'
  const ast = await openapiTS(source, { alphabetize: true })
  const client = '// Generated by pnpm openapi. Do not edit.\n' + astToString(ast)
  if (check) {
    for (const [name, expected] of [
      [file, source],
      [types, client],
      [mapPath, routes],
    ] as const) {
      if (readFileSync(name, 'utf8').replaceAll('\r\n', '\n') !== expected)
        throw new Error('Outdated file: ' + name + '. Run pnpm openapi')
    }
  } else {
    mkdirSync('docs/api', { recursive: true })
    mkdirSync('packages/contracts/src/generated', { recursive: true })
    writeFileSync(file, source)
    writeFileSync(types, client)
    writeFileSync(mapPath, routes)
  }
  console.log(operations.length + ' API operations checked')
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await publish(process.argv.includes('--check'))
