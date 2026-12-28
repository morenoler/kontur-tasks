import { z } from 'zod'
import type { AiProvider, Inference } from '../../domain/src/ai-provider.js'
import { aiRuntime, type AiConfig } from './ai-runtime.js'

const count = z.int().min(0).max(10_000_000)
const usage = z.object({ prompt_eval_count: count, eval_count: count })
const complete = z.object({
  done: z.literal(true),
  done_reason: z.literal('stop').optional(),
  message: z.object({
    role: z.literal('assistant'),
    content: z.string().trim().min(1).max(131072),
    tool_calls: z.array(z.never()).optional(),
  }),
})
const limit = 512 * 1024
async function readReply(response: Response): Promise<Inference> {
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    return { status: 'UNAVAILABLE' }
  }
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel()
    return { status: 'INVALID_RESPONSE' }
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      length += part.value.byteLength
      if (length > limit) {
        await reader.cancel()
        return { status: 'INVALID_RESPONSE' }
      }
      chunks.push(part.value)
    }
  } finally {
    reader.releaseLock()
  }
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
  } catch {
    return { status: 'INVALID_RESPONSE' }
  }
  const meter = usage.safeParse(raw)
  if (!meter.success) return { status: 'INVALID_RESPONSE' }
  const tokens = { input_tokens: meter.data.prompt_eval_count, output_tokens: meter.data.eval_count }
  const result = complete.safeParse(raw)
  if (!result.success) return { status: 'INVALID_RESPONSE', usage: tokens }
  return { status: 'OK', content: result.data.message.content, usage: tokens }
}

export function ollama(config: AiConfig): AiProvider {
  const runtime = aiRuntime(config)
  return async (turn, cancel) => {
    if (
      !config.AI_OLLAMA_URL ||
      runtime.deployment !== turn.deployment ||
      !runtime.models.some((m) => m.model === turn.model)
    )
      return { status: 'UNAVAILABLE' }
    if (cancel?.aborted) return { status: 'CANCELLED' }
    const timeout = AbortSignal.timeout(40_000)
    const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
    if (config.AI_OLLAMA_TOKEN) headers.authorization = 'Bearer ' + config.AI_OLLAMA_TOKEN
    try {
      const body = JSON.stringify({
        model: turn.model,
        stream: false,
        think: false,
        format: turn.format,
        messages: [
          { role: 'system', content: turn.system },
          { role: 'user', content: JSON.stringify(turn.data) },
        ],
        options: { num_predict: turn.max_output_tokens, temperature: 0 },
      })
      if (Buffer.byteLength(body) > limit) return { status: 'INVALID_RESPONSE' }
      const res = await fetch(config.AI_OLLAMA_URL + '/api/chat', {
        method: 'POST',
        body,
        headers,
        signal,
        redirect: 'error',
      })
      return await readReply(res)
    } catch {
      // Never include the prompt, network address, response or credential in logs.
      return { status: cancel?.aborted ? 'CANCELLED' : timeout.aborted ? 'TIMEOUT' : 'UNAVAILABLE' }
    }
  }
}
