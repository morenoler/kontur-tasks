import { test } from 'node:test'
import assert from 'node:assert/strict'
import { profileInput } from '../../packages/contracts/src/features.js'
import { presets, moduleCodes } from '../../packages/contracts/src/feature-options.js'
import {
  accessFor,
  profileForm,
  profileBody,
  limitInput,
  disabledBy,
  usagePercent,
} from '../../apps/web/src/feature-model.js'
import { errorKey } from '../../apps/web/src/organization.js'

test('X3-02 выключенные команды следуют общему каталогу API, доступ к экспорту сохраняется', () => {
  const sandbox = profileForm({ ...presets.SCALE, profile: 'SCALE', sandbox: true })
  assert.ok(
    sandbox.modules.includes('SANDBOX') &&
      !sandbox.modules.includes('INTEGRATIONS') &&
      !sandbox.modules.includes('IDENTITY'),
  )
  const core = accessFor(presets.CORE.modules)
  const team = accessFor(presets.TEAM.modules)
  const all = accessFor(moduleCodes)
  assert.ok(core('releaseNotes.create') && core('releaseTemplate.list') && !core('releaseNotes.preview'))
  assert.ok(core('attachment.create') && core('export.create'))
  assert.ok(!core('rule.create') && !core('dashboard.list') && !core('filter.subscribe'))
  assert.ok(team('rule.create') && team('goal.update') && team('team.list'))
  assert.ok(!team('sandbox.publish') && !team('oidc.create'))
  assert.ok(all('sandbox.preview') && all('ai.apply'))
  assert.equal(errorKey({ status: 403, code: 'FEATURE_DISABLED' }), 'feature')
  assert.equal(errorKey({ status: 409, code: 'QUOTA_EXCEEDED' }), 'quota')
})

test('X3-02 переключение профиля не изменяет предустановку, пустое поле означает отсутствие предела', () => {
  const original = { profile: 'SCALE' as const, ...presets.SCALE }
  const draft = profileForm(original)
  assert.deepEqual(profileBody(draft), { profile: 'SCALE' })
  const custom = {
    ...draft,
    profile: 'CUSTOM' as const,
    modules: draft.modules.filter((m) => m !== 'FILES'),
    limits: { ...draft.limits, AI_REQUESTS: '0', STORAGE_BYTES: '4096' },
  }
  assert.deepEqual(disabledBy(original.modules, custom.modules), ['FILES'])
  const body = profileBody(custom)!
  assert.ok(profileInput.safeParse(body).success)
  assert.deepEqual(body.limits, { ACTIVE_USERS: null, STORAGE_BYTES: 4096, JOBS: null, AI_REQUESTS: 0 })
  assert.ok(presets.SCALE.modules.includes('FILES'))
  assert.equal(presets.SCALE.limits.STORAGE_BYTES, null)
  for (const value of ['1.5', '-1', '1e3', '1 234', '9007199254740992'])
    assert.equal(limitInput(value), undefined)
  assert.equal(limitInput(''), null)
  assert.equal(limitInput('0'), 0)
  assert.equal(profileBody({ ...custom, limits: { ...custom.limits, JOBS: '-2' } }), undefined)
})

test('X3-02 индикатор не выходит за пределы при понижении лимита ниже текущего использования', () => {
  assert.equal(usagePercent(101, 100), 100)
  assert.equal(usagePercent(0, 0), 0)
  assert.equal(usagePercent(1, 0), 100)
  assert.equal(usagePercent(15, 100), 15)
  assert.equal(usagePercent(100, null), null)
})
