import { createPortal } from '../../domain/src/service-admin.js'
import { addProfile } from '../../domain/src/service-profiles.js'
import { replyAsAgent } from '../../domain/src/service-replies.js'
import { createPortalRequest } from '../../domain/src/service-requests.js'
import type { Workspace } from './sample-workspace.js'

export async function prepareService({ tx, ctx, config, person, project, ids }: Workspace) {
  const portal = await createPortal(tx, ctx, config.SESSION_SECRET, {
    project_id: project.id,
    name: 'Служба ИТ',
    slug: 'help',
    locale: 'ru',
    theme: '#1253AC',
    enabled: true,
    team_ids: [],
    channels: ['PORTAL'],
    assistant: '',
    routes: [],
  })
  for (const index of [2, 3]) await addProfile(tx, await person(0), portal.id, ids.people[index]!.id)
  const agent = await person(1),
    customer = await person(2),
    other = await person(3)
  const type = portal.services[0]!
  const request = (actor: typeof customer, summary: string, description: string) =>
    createPortalRequest(tx, actor, portal.slug, {
      request_type_id: type.id,
      form_revision_id: type.form_revision_id,
      answers: { summary, description },
      attachment_ids: [],
    })
  const first = await request(
    customer,
    'Нужен ноутбук для командировки',
    'В понедельник уезжаю в филиал на неделю. Нужен ноутбук с зарядным устройством.',
  )
  await replyAsAgent(tx, agent, first.id, {
    body: 'Проверить резерв техники у дежурного инженера.',
    visibility: 'INTERNAL',
    attachment_ids: [],
  })
  await replyAsAgent(tx, agent, first.id, {
    body: 'Подготовим ноутбук к пятнице. В каком офисе вам удобнее его получить?',
    visibility: 'SHARED',
    attachment_ids: [],
  })
  await request(
    other,
    'В переговорной пропадает звук',
    'В комнате на втором этаже микрофон отключается через несколько минут после начала звонка.',
  )
}
