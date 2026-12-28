import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import type { Page } from '../../packages/contracts/src/client.js'
import type { Project, ProjectDetail } from '../../packages/contracts/src/types.js'
import { apiFixture, smoke } from '../fixtures/api.js'

test('B2-03 B2-06 A3-03: project search ranks a key before partial matches and binds pagination to the selection', async (t) => {
  const f = await apiFixture(t)
  const anna = await f.login()
  const other = await f.login('owner@north.test')
  const create = async (key: string, name: string) => {
    const response = await anna.send('/projects', {
      method: 'POST',
      body: { name, key, kind: 'SOFTWARE', template: 'STANDARD' },
    })
    assert.equal(response.statusCode, 201, response.body)
    return response.json<ProjectDetail>()
  }
  const pickup = await create('SHOP', 'Ярмарка выдачи')
  const first = await create('EARLY', '01 SHOP · ВИТРИНА 50%')
  const next = await create('NEXT', '02 shop · Витрина_2')
  await create('LATER', '02 shop · Витрина_2')
  const select = async (q: string, extra = '') => {
    const url = '/projects?q=' + encodeURIComponent(q) + extra
    const result = await anna.send(url)
    assert.equal(result.statusCode, 200, result.body)
    return result.json<Page<Project>>()
  }
  const page1 = await select('sHop', '&limit=1')
  assert.equal(page1.data[0]?.id, pickup.id)
  assert.ok(page1.has_more && page1.next_cursor)
  const after = '&limit=1&cursor=' + encodeURIComponent(page1.next_cursor)
  const page2 = await select('sHop', after)
  assert.equal(page2.data[0]?.id, first.id)
  assert.equal((await anna.send('/projects?q=50' + after)).json().code, 'CURSOR_INVALID')
  assert.equal((await other.send('/projects?q=sHop' + after)).json().code, 'CURSOR_INVALID')
  const ids: string[] = []
  let page = await select('  ВиТрИНа ', '&limit=1')
  for (let i = 0; i < 5; i++) {
    ids.push(...page.data.map((x) => x.key))
    if (!page.has_more) break
    page = await select('ВиТрИНа', '&limit=1&cursor=' + encodeURIComponent(page.next_cursor!))
  }
  assert.equal(page.has_more, false)
  assert.deepEqual(ids.sort(), ['EARLY', 'LATER', 'NEXT'])
  assert.deepEqual(
    (await select('%')).data.map((x) => x.key),
    ['EARLY'],
  )
  assert.deepEqual((await select('_')).data.map((x) => x.key).sort(), ['LATER', 'NEXT'])
  assert.equal((await select('shop ярмарка')).data[0]?.key, 'SHOP')
  assert.equal((await select('выдачи shop')).data[0]?.key, 'SHOP')
  assert.equal((await select('нет совпадений')).has_more, false)
  assert.equal((await anna.send('/projects?q=' + 'x'.repeat(161))).json().code, 'VALIDATION_ERROR')
  for (const tenant of [smoke.north, smoke.south]) {
    other.tenant = tenant
    const visible = await other.send('/projects?q=shop')
    assert.equal(visible.statusCode, 200)
    assert.deepEqual(visible.json(), { data: [], has_more: false, next_cursor: null })
  }
  const archived = await anna.send('/projects/' + next.id + '/archive', {
    method: 'POST',
    key: randomUUID(),
    version: next.version,
  })
  assert.equal(archived.statusCode, 200, archived.body)
  assert.equal((await select('NEXT')).data.length, 0)
  assert.deepEqual(
    (await select('вИтрина', '&archived=true')).data.map((p) => p.key),
    ['NEXT'],
  )
  assert.equal((await select('NEXT', '&archived=true&permission=data.export')).data.length, 0)
})
