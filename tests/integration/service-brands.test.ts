import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type {
  ServicePortal,
  ServiceType,
  CustomerProfile,
  PortalCatalog,
  PortalRequest,
} from '../../packages/contracts/src/service.js'
import type { ProfileRolePolicy, BrandRoute } from '../../packages/contracts/src/service-brands.js'
import type { ProjectDetail } from '../../packages/contracts/src/types.js'
import { saveTeam } from '../../packages/domain/src/teams.js'
import { smoke } from '../fixtures/api.js'
import { serviceFixture } from '../fixtures/service.js'
import { send, post, put } from '../fixtures/service-sla.js'
import { patch } from '../fixtures/workflow.js'

const brands = '/service/brands'
const brand = (id: string) => brands + '/' + id
const profile = (id: string) => '/service/profiles/' + id
const portal = (id: string) => '/service/portals/' + id

test('S3-05 AC-S3-03 · два бренда одного клиента сохраняют отдельные истории, настройки и закрытые заметки', async (t) => {
  const f = await serviceFixture(t)
  const team = await f.run(smoke.anna, (tx, ctx) =>
    saveTeam(tx, ctx, { name: 'Единая поддержка', member_ids: [smoke.ivan] }),
  )
  const { project_id, slug, ...configuration } = f.settings
  assert.equal(project_id, f.project_id)
  assert.equal(slug, f.portal.slug)
  await send(f.admin, portal(f.portal.id), put({ ...configuration, team_ids: [team.id] }, f.portal.version))
  const definition = {
    ...f.settings,
    slug: 'rental',
    name: 'Аренда техники',
    locale: 'en',
    theme: '#304560',
    team_ids: [team.id],
    assistant: 'Уточнить марку',
  }
  const command = { ...post(definition), key: randomUUID() }
  const second = await send<ServicePortal>(f.admin, brands, command, 201)
  assert.deepEqual(await send(f.admin, brands, command, 201), second)
  await send(f.admin, brands, post(definition), 409)
  await send(f.agent, brands, command, 403)
  assert.equal(second.locale, 'en')
  assert.deepEqual(second.team_ids, [team.id])
  const other = await send<CustomerProfile>(
    f.admin,
    portal(second.id) + '/profiles',
    post({ user_id: f.customer_id }),
    201,
  )
  const first = await f.create()
  const catalog = await send<PortalCatalog>(f.customer, '/portal/rental/catalog')
  assert.equal(catalog.portal.theme, definition.theme)
  assert.equal(JSON.stringify(catalog).includes(definition.assistant), false)
  const service = catalog.services[0]!
  const next = await send<PortalRequest>(
    f.customer,
    '/portal/rental/requests',
    post({
      ...f.input,
      request_type_id: service.id,
      form_revision_id: service.form.revision_id,
      answers: { summary: 'Аренда', description: 'Нужен проектор' },
    }),
    201,
  )
  const notes = ['Закрыто для клиента А', 'Закрыто для клиента Б']
  const firstProfile = await send<CustomerProfile>(
    f.admin,
    profile(f.profile.id),
    patch(
      { notes: notes[0], products: ['Поставка'], terms: 'Скидка при повторном заказе' },
      f.profile.version,
    ),
  )
  const secondProfile = await send<CustomerProfile>(
    f.admin,
    profile(other.id),
    patch({ notes: notes[1], products: ['Аренда'], terms: 'На два дня' }, other.version),
  )
  assert.deepEqual(
    firstProfile.requests?.map((r) => r.id),
    [first.id],
  )
  assert.deepEqual(
    secondProfile.requests?.map((r) => r.id),
    [next.id],
  )
  assert.equal(firstProfile.email, secondProfile.email)
  assert.equal(secondProfile.organizations?.length, 0)
  assert.equal(JSON.stringify(firstProfile).includes(notes[1]!), false)
  assert.equal(JSON.stringify(secondProfile).includes(notes[0]!), false)
  for (const [slug, own, foreign] of [
    ['help', first.id, next.id],
    ['rental', next.id, first.id],
  ] as const) {
    const base = '/portal/' + slug + '/requests'
    const list = await send<{ data: PortalRequest[] }>(f.customer, base)
    assert.deepEqual(
      list.data.map((row) => row.id),
      [own],
    )
    const request = await send<PortalRequest>(f.customer, base + '/' + own)
    for (const secret of notes) assert.equal(JSON.stringify([list, request]).includes(secret), false)
    await send(f.customer, base + '/' + foreign, undefined, 404)
  }
  for (const id of [f.profile.id, other.id]) {
    await send(f.customer, profile(id), undefined, 403)
    await send(f.customer, profile(id), patch({ notes: 'Изменить' }), 403)
  }
  await send(f.second, '/portal/rental/catalog', undefined, 404)
})

test('S3-05 · персональная настройка перекрывает ролевую, запись без чтения не раскрывает состав организации', async (t) => {
  const f = await serviceFixture(t)
  const base = brand(f.portal.brand_id),
    roles = base + '/profile-roles',
    options = base + '/organization-options'
  const grants = portal(f.portal.id) + '/grants',
    organizations = portal(f.portal.id) + '/organizations',
    path = profile(f.profile.id)
  const initial = await send<ProfileRolePolicy>(f.admin, roles)
  assert.equal(initial.version, 1)
  await send(f.agent, roles, undefined, 403)
  await send(f.customer, roles, undefined, 403)
  await send(f.agent, options, undefined, 403)
  const data = structuredClone(initial.data)
  const agent = data.find((item) => item.role === 'agent')!
  for (const field of agent.grants) {
    field.can_read = ['products', 'requests'].includes(field.field)
    field.can_write = ['terms', 'organizations'].includes(field.field)
  }
  const applied = await send<ProfileRolePolicy>(f.admin, roles, put({ data }, 1))
  assert.equal(applied.version, 2)
  await send(f.admin, roles, put({ data }, 1), 412)
  await send(f.agent, roles, put({ data }, 2), 403)
  const broken = structuredClone(data)
  broken[0]!.grants.find((item) => item.field === 'requests')!.can_write = true
  await send(f.admin, roles, put({ data: broken }, 2), 422)
  await send(f.admin, roles, put({ data: [agent, agent] }, 2), 422)
  const stored = await send<CustomerProfile>(
    f.admin,
    path,
    patch({ products: ['Продукт'], terms: 'Льготный срок', notes: 'Закрытая заметка' }, 1),
  )
  const visible = await send<CustomerProfile>(f.agent, path)
  assert.deepEqual(visible.products, ['Продукт'])
  assert.equal(visible.terms, undefined)
  assert.equal(visible.notes, undefined)
  assert.deepEqual(visible.requests, [])
  assert.equal(visible.organizations, undefined)
  assert.deepEqual(new Set(visible.writable), new Set(['terms', 'organizations']))
  assert.deepEqual(await send(f.agent, options), { data: [{ id: f.org_id, name: f.org.name }] })
  await send(f.agent, organizations, undefined, 403)
  const command = { ...patch({ terms: 'Замена без чтения', org_ids: [] }, stored.version), key: randomUUID() }
  const result = await send<CustomerProfile>(f.agent, path, command)
  assert.equal(result.terms, undefined)
  assert.equal(result.organizations, undefined)
  const after = await send<CustomerProfile>(f.admin, path)
  assert.equal(after.terms, 'Замена без чтения')
  assert.deepEqual(after.organizations, [])
  assert.deepEqual(await send(f.admin, grants), { data: [] })
  const exception = {
    user_id: smoke.ivan,
    grants: [
      { field: 'products', can_read: false, can_write: false },
      { field: 'terms', can_read: true, can_write: false },
    ],
  }
  assert.deepEqual(await send(f.admin, grants, { method: 'PUT', body: exception }), { data: [exception] })
  const overridden = await send<CustomerProfile>(f.agent, path)
  assert.equal(overridden.products, undefined)
  assert.equal(overridden.terms, 'Замена без чтения')
  assert.deepEqual(overridden.writable, ['organizations'])
  await send(f.agent, path, command, 403)
  await send(f.admin, grants, { method: 'PUT', body: { user_id: smoke.ivan, grants: [] } })
  assert.equal((await send<CustomerProfile>(f.agent, path)).terms, undefined)
  const admin = data.find((item) => item.role === 'project_admin')!
  admin.grants.find((item) => item.field === 'organizations')!.can_read = false
  admin.grants.find((item) => item.field === 'notes')!.can_write = false
  await send(f.admin, roles, put({ data }, 2))
  await send(f.admin, path, patch({ notes: 'Подмена' }, after.version), 403)
  await send(f.admin, organizations, undefined, 403)
  await send(f.admin, organizations, post({ name: 'Другая', active: true, user_ids: [] }), 403)
  await send(f.admin, brand(randomUUID()) + '/profile-roles', undefined, 404)
})

test('S3-05 · первое совпадение по услуге выбирает проект, резервная очередь обслуживает остальные обращения', async (t) => {
  const f = await serviceFixture(t)
  const destination = await send<ProjectDetail>(
    f.admin,
    '/projects',
    post({ key: 'NET', name: 'Сеть', kind: 'SERVICE', template: 'SERVICE' }),
    201,
  )
  const remote = await send<ServicePortal>(
    f.admin,
    brands,
    post({ ...f.settings, project_id: destination.id, slug: 'net' }),
    201,
  )
  const target = remote.services[0]!
  const service_name = 'Установка'
  const configured = await send<ServicePortal>(
    f.admin,
    brands,
    post({
      ...f.settings,
      slug: 'regional',
      routes: [
        { service_name, project_id: destination.id },
        { service_name, project_id: f.project_id },
      ],
    }),
    201,
  )
  const preview = (title: string) =>
    send<BrandRoute>(f.admin, brand(configured.brand_id) + '/route?service_name=' + encodeURIComponent(title))
  const primary = await preview('устАНОВка')
  const fallback = await preview('Принтеры')
  assert.equal(primary.project_id, destination.id)
  assert.equal(primary.fallback, false)
  assert.equal(fallback.project_id, f.project_id)
  assert.equal(fallback.fallback, true)
  const defaults = await f.run(smoke.anna, (tx) =>
    tx
      .selectFrom('service_queues')
      .select(['id', 'project_id'])
      .where('id', 'in', [primary.queue_id, fallback.queue_id])
      .where('is_default', '=', true)
      .execute(),
  )
  assert.equal(defaults.length, 2)
  const endpoint = portal(configured.id)
  await send(f.admin, endpoint + '/profiles', post({ user_id: f.customer_id }), 201)
  const custom = await send<ServiceType>(
    f.admin,
    endpoint + '/types',
    post({
      name: service_name,
      project_id: destination.id,
      enabled: true,
      form_revision_id: target.form_revision_id,
      status_map: target.status_map,
    }),
    201,
  )
  const offer = await send<PortalCatalog>(f.customer, '/portal/regional/catalog')
  assert.deepEqual(
    new Set(offer.services.map((item) => item.id)),
    new Set([custom.id, configured.services[0]!.id]),
  )
  const create = (type: ServiceType) =>
    send<PortalRequest>(
      f.customer,
      '/portal/regional/requests',
      post({ ...f.input, request_type_id: type.id, form_revision_id: type.form_revision_id }),
      201,
    )
  assert.match((await create(custom)).key, /^NET-/)
  assert.match((await create(configured.services[0]!)).key, /^HELP-/)
  await send(f.agent, brand(configured.brand_id) + '/route?service_name=Net', undefined, 403)
})
