import { scimError } from '../../packages/contracts/src/scim.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  operations,
  successStatus,
  errorSchema,
  hasCommandKey,
} from '../../packages/contracts/src/catalog.js'
import { generateSpec, publish } from '../../scripts/openapi.js'

test('A1-02 A3-01: every endpoint has scope, operationId, two verified examples and versioned client bindings', async () => {
  const doc = generateSpec()
  assert.equal(doc.openapi, '3.1.0')
  for (const op of operations) {
    const route = doc.paths[op.path]?.[op.method.toLowerCase()] as {
      operationId: string
      'x-scope': string
      parameters: { name: string }[]
      responses: Record<string, unknown>
    }
    assert.equal(route.operationId, op.id)
    assert.equal(route['x-scope'], op.scope)
    assert.equal(op.examples.length, 2)
    assert.ok(route.responses[successStatus(op)])
    const headers = route.parameters.map((h) => h.name)
    if (hasCommandKey(op)) assert.ok(headers.includes('Idempotency-Key'))
    if (op.match) assert.ok(headers.includes('If-Match'))
    for (const example of op.examples) {
      const success = (example.status ?? successStatus(op)) < 400
      if (success) {
        if (op.request) assert.ok(op.request.safeParse(example.body).success, 'Request: ' + op.id)
        if (op.response) assert.ok(op.response.safeParse(example.result).success, 'Response: ' + op.id)
      } else {
        assert.ok((op.scope === 'scim' ? scimError : errorSchema).safeParse(example.result).success, op.id)
      }
    }
  }
  await publish(true)
})
