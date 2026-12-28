import type { TestContext } from 'node:test'
import type {
  FeedbackImport,
  FeedbackReceipt,
  FeedbackSource,
  SignalInput,
} from '../../packages/contracts/src/feedback.js'
import { smoke, type Browser } from './api.js'
import { ideaFixture } from './ideas.js'
import { call, post, put } from './service-wire.js'

export const sourcePath = (id: string) => '/feedback/sources/' + id
export const itemPath = (id: string) => '/feedback/items/' + id
export const signals = '/feedback/signals'
export const signalPath = (id: string) => signals + '/' + id
export const inputFor = (source_id: string, external_key = 'answer-1'): FeedbackImport => ({
  source_id,
  external_key,
  customer_id: 'client-1',
  organization_id: 'org-1',
  author: 'Юлия Светлова',
  organization: 'Лавандовый берег',
  occurred_at: '2026-10-05T11:30:00+03:00',
  body: '  📦 Быстрый адрес 🚀\nПриходится вводить заново. ',
  readers: [smoke.ivan],
})
export const part = (item_id: string, start = 2, end = 3, revision = 1) => ({ item_id, start, end, revision })
export async function feedbackFixture(t: TestContext) {
  const f = await ideaFixture(t)
  const root = f.path + '/feedback'
  const sources = root + '/sources'
  const inbox = root + '/items'
  const existing = root + '/signals'
  const register = (name = 'Интервью', owner_id: string = smoke.anna) =>
    call<FeedbackSource>(f.admin, sources, post({ name, owner_id }), 201)
  const source = await register()
  const input = inputFor(source.id)
  const receive = (key = 'answer-1', overrides: Partial<FeedbackImport> = {}, user = f.admin) =>
    call<FeedbackReceipt>(user, inbox, post({ ...input, external_key: key, ...overrides }), 201)
  const publish = (
    item: FeedbackReceipt,
    readers: string[] = [smoke.ivan],
    confirmed = true,
    by: Browser = f.admin,
  ) => call<FeedbackReceipt>(by, itemPath(item.id) + '/audience', put({ readers, confirmed }, item.version))
  const signal = (excerpts: SignalInput['excerpts'], title = 'Нужна доставка', user = f.admin) =>
    call<FeedbackReceipt>(user, signals, post({ project_id: f.project.id, title, excerpts }), 201)
  return { ...f, source, sources, inbox, existing, register, receive, publish, signal, feedbackInput: input }
}
