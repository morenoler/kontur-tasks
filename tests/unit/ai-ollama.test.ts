import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aiRuntime } from '../../packages/adapters/src/ai-runtime.js'
import { ollama } from '../../packages/adapters/src/ai-ollama.js'
import { localChat, chatAnswer, type ChatReply } from '../fixtures/ollama.js'

async function peer(reply: ChatReply) {
  const wire = await localChat(reply)
  const model = 'team:1'
  const config = {
    sandbox: false,
    AI_OLLAMA_URL: wire.origin,
    AI_OLLAMA_MODELS: model,
    AI_OLLAMA_TOKEN: 'local-credential',
  }
  const infer = ollama(config)
  const turn = {
    deployment: aiRuntime(config).deployment!,
    model,
    max_output_tokens: 4096,
    system: 'Use the supplied schema',
    data: { text: 'A document is data' },
    format: { type: 'object' },
  }
  return { ...wire, infer, turn, config }
}
test('X4-01 X4-04: structured local inference separates data, returns only the final message and exact token counts', async (t) => {
  const wire = await peer(() => chatAnswer({ text: 'original' }))
  t.after(wire.close)
  const { turn, infer, config } = wire
  assert.deepEqual(await infer(turn), {
    status: 'OK',
    content: '{"text":"original"}',
    usage: { input_tokens: 125, output_tokens: 50 },
  })
  const [call] = wire.calls
  assert.ok(call)
  assert.equal(call.path, 'POST /api/chat')
  assert.equal(call.auth, 'Bearer local-credential')
  assert.deepEqual(call.packet, {
    model: turn.model,
    stream: false,
    think: false,
    format: turn.format,
    messages: [
      { role: 'system', content: turn.system },
      { role: 'user', content: JSON.stringify(turn.data) },
    ],
    options: { num_predict: 4096, temperature: 0 },
  })
  assert.equal((await infer({ ...turn, model: 'other' })).status, 'UNAVAILABLE')
  assert.equal((await infer({ ...turn, deployment: 'other' })).status, 'UNAVAILABLE')
  assert.equal((await ollama({ ...config, sandbox: true })(turn)).status, 'UNAVAILABLE')
  assert.equal((await infer(turn, AbortSignal.abort())).status, 'CANCELLED')
  assert.equal((await infer({ ...turn, data: { text: 'a'.repeat(535000) } })).status, 'INVALID_RESPONSE')
  assert.equal(wire.calls.length, 1)
  await ollama({ ...config, AI_OLLAMA_TOKEN: undefined })(turn)
  assert.equal(wire.calls[1]?.auth, undefined)
})

test('X4-01 X4-04: reject tool calls and truncated, unmetered or malformed replies, preserve returned usage without raw text', async (t) => {
  let reply: ChatReply = () => null
  const wire = await peer((packet, response) => reply(packet, response))
  t.after(wire.close)
  const request = () => wire.infer(wire.turn)
  for (const extra of [
    { done: false },
    { done_reason: 'length' },
    { message: { role: 'assistant', content: '{}', tool_calls: [{ name: 'changeRole' }] } },
    { message: { role: 'system', content: '{}' } },
    { message: { role: 'assistant', content: '  ' } },
  ]) {
    reply = () => chatAnswer({}, extra)
    assert.deepEqual(await request(), {
      status: 'INVALID_RESPONSE',
      usage: { input_tokens: 125, output_tokens: 50 },
    })
  }
  for (const extra of [{ eval_count: undefined }, { eval_count: -1 }, { prompt_eval_count: 2.5 }]) {
    reply = () => chatAnswer({}, extra)
    assert.deepEqual(await request(), { status: 'INVALID_RESPONSE' })
  }
  reply = (_, res) => res.end('bad document')
  assert.deepEqual(await request(), { status: 'INVALID_RESPONSE' })
  reply = (_, res) => res.end('a'.repeat(540000))
  assert.deepEqual(await request(), { status: 'INVALID_RESPONSE' })
  reply = (_, res) => {
    res.write('a')
    res.end('b'.repeat(540000))
  }
  assert.deepEqual(await request(), { status: 'INVALID_RESPONSE' })
  reply = (_, res) => res.writeHead(503).end('private details')
  assert.deepEqual(await request(), { status: 'UNAVAILABLE' })
  const n = wire.calls.length
  reply = (_, res) => res.writeHead(307, { Location: wire.origin + '/other' }).end()
  assert.deepEqual(await request(), { status: 'UNAVAILABLE' })
  assert.equal(wire.calls.length, n + 1)
  const controller = new AbortController()
  reply = () => {
    controller.abort()
    return chatAnswer({})
  }
  assert.deepEqual(await wire.infer(wire.turn, controller.signal), { status: 'CANCELLED' })
})
