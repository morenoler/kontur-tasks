import type { TestContext } from 'node:test'
import { aiRunner } from '../../apps/worker/src/ai.js'
import type {
  DialogueStart,
  DialogueReceipt,
  PortalDialogue,
  DialogueTranscript,
  DialogueLink,
} from '../../packages/contracts/src/portal-dialogues.js'
import type { NewArticle, KnowledgeArticle } from '../../packages/contracts/src/service-knowledge.js'
import type { AiPolicy, AiSettings } from '../../packages/contracts/src/ai-settings.js'
import type { AiReport } from '../../packages/contracts/src/ai-sessions.js'
import { aiPath, policy } from './ai.js'
import { serviceFixture } from './service.js'
import { call, post, put } from './service-wire.js'
import { localChat, chatAnswer, type ChatReply } from './ollama.js'

export const prompt = 'Как проверить заказ?'
export const answer = { ref: 'A1', quote: 'Откройте список заказов.' }
export const route = '/portal/help/dialogues'
export const link = (id: string) => route + '/' + id
export async function dialogueDesk(t: TestContext, settings: Partial<AiPolicy> | null = {}) {
  let reply: ChatReply = () => chatAnswer(answer)
  const peer = await localChat((q, res) => reply(q, res))
  t.after(peer.close)
  const f = await serviceFixture(t, false, {
    AI_OLLAMA_URL: peer.origin,
    AI_OLLAMA_MODELS: policy.model,
    AI_OLLAMA_TOKEN: 'test-credential',
  })
  const { input, portal, admin, agent, customer, project_id } = f
  const enable = (changes: Partial<AiPolicy>, version = 1) =>
    call<AiSettings>(
      admin,
      aiPath,
      put(
        {
          enabled: true,
          policy: { ...policy, field_types: ['KNOWLEDGE'], project_ids: [project_id], ...changes },
        },
        version,
      ),
    )
  if (settings) await enable(settings)
  const disable = (version = 2) => call<AiSettings>(admin, aiPath, put({ enabled: false }, version))
  const usage = () => call<AiReport>(admin, aiPath + '/usage')
  const article: NewArticle = {
    portal_id: portal.id,
    title: 'Проверка заказа',
    body: answer.quote + ' Выберите строку с номером.',
    language: 'ru',
    state: 'PUBLISHED',
    audience: 'BRAND',
    organization_ids: [],
  }
  const publish = (changes: Partial<NewArticle> = {}) =>
    call<KnowledgeArticle>(
      admin,
      '/service/projects/' + project_id + '/articles',
      post({ ...article, ...changes }),
      201,
    )
  const runAi = aiRunner(f.db, f.config)
  const start: DialogueStart = {
    request_type_id: input.request_type_id,
    form_revision_id: input.form_revision_id,
    question: prompt,
  }
  const begin = (question = prompt) =>
    call<DialogueReceipt>(customer, route, post({ ...start, question }), 201)
  const read = (id: string) => call<PortalDialogue>(customer, link(id))
  const transcript = (id: string) => call<DialogueTranscript>(agent, '/service/requests/' + id + '/dialogue')
  const transfer = (d: DialogueReceipt) =>
    call<DialogueReceipt>(customer, link(d.id) + '/transfer', post({}, d.version))
  const confirm = (d: DialogueReceipt, shared_turn_ids: string[] = []) =>
    call<DialogueLink>(customer, link(d.id) + '/confirm', post({ ...input, shared_turn_ids }, d.version))
  const next = (d: DialogueReceipt, question = prompt) =>
    call<DialogueReceipt>(customer, link(d.id) + '/messages', post({ question }, d.version))
  return {
    ...f,
    begin,
    start,
    read,
    transfer,
    confirm,
    next,
    transcript,
    enable,
    disable,
    usage,
    publish,
    peer,
    runAi,
    reply: (fn: ChatReply) => {
      reply = fn
    },
  }
}
