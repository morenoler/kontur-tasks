import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { authCommand, authError, validateAuth } from '../../apps/web/src/auth-form.js'
import { allowedPassword, isUnauthenticated, readTicket, safeReturn, tenantUrl } from '../../apps/web/src/identity.js'
import { workspacePath } from '../../apps/web/src/api.js'

const fields = { email: ' person@example.org ', password: 'a'.repeat(12), repeat: 'a'.repeat(12), name: ' Person ' }

test('B1-01 приглашение не отправляет лишние данные и не подменяет адрес', () => {
  assert.deepEqual(authCommand('confirm', 'once', fields), {
    action: 'accept-invitation', body: { token: 'once' },
  })
  assert.deepEqual(authCommand('join', 'once', fields), {
    action: 'accept-invitation', body: { token: 'once', name: 'Person', password: fields.password },
  })
  assert.equal(validateAuth('join', { ...fields, name: '  ' }).name, 'missing')
  assert.deepEqual(validateAuth('confirm', { ...fields, password: '' }), {})
  assert.equal(readTicket('?token=old', '#token=link%2Btest'), 'link+test')
  assert.equal(readTicket('?token=link', ''), 'link')
  assert.equal(readTicket('?name=link', '#demo'), '')
})

test('B1-02 ограничения нового пароля считают символы, включая составные пары UTF-16', () => {
  for (const [length, expected] of [[11, false], [12, true], [128, true], [129, false]] as const) {
    const password = '🗂'.repeat(length)
    assert.equal(allowedPassword(password), expected)
    const result = validateAuth('reset', { ...fields, password, repeat: password })
    assert.deepEqual(result, expected ? {} : { password: 'passwordHint' })
  }
  assert.equal(validateAuth('reset', { ...fields, repeat: 'b'.repeat(12) }).repeat, 'passwordMismatch')
  assert.deepEqual(authCommand('reset', 'once', fields).body, { token: 'once', password: fields.password })
  assert.deepEqual(authCommand('recover', '', fields).body, { email: 'person@example.org' })
  assert.equal(validateAuth('recover', { ...fields, email: '' }).email, 'missing')
  assert.equal(validateAuth('recover', { ...fields, email: 'a@@b' }).email, 'invalidEmail')
})

test('B1-02 формы входа и восстановления не раскрывают существование адреса', () => {
  assert.deepEqual(authCommand('login', '', fields).body, { email: 'person@example.org', password: fields.password })
  assert.deepEqual(validateAuth('login', fields), {})
  assert.deepEqual(validateAuth('login', { ...fields, email: '  ', password: '' }), {
    email: 'missing', password: 'missing',
  })
  assert.equal(authError({ status: 401 }, 'login'), 'incorrect')
  assert.equal(authError({ status: 403 }, 'login'), 'incorrect')
  assert.equal(authError({ status: 429 }, 'login'), 'wait')
  assert.equal(authError(new TypeError(), 'login'), 'offline')
  assert.equal(authError({ status: 410 }, 'reset'), 'expired')
  assert.equal(authError({ status: 403 }, 'confirm'), 'wrongAccount')
  assert.equal(authError({ status: 409 }, 'join'), 'existing')
  assert.equal(authError({ status: 422, errors: [{ field: 'password' }] }, 'reset'), 'passwordHint')
  assert.equal(authError({ status: 422, errors: [{ field: 'token' }] }, 'join'), 'expired')
  assert.equal(authError({ status: 400 }, 'login'), 'invalid')
  assert.ok(isUnauthenticated({ status: 401 }))
  assert.ok(isUnauthenticated({ code: 'UNAUTHENTICATED' }))
  assert.ok(!isUnauthenticated({ status: 403 }))
  assert.ok(!isUnauthenticated(null))
})

test('B2-03 A3-01 возврат после входа ограничен внутренней страницей организации', () => {
  const path = tenantUrl('north', '/search?jql=type%3DBug')
  assert.equal(safeReturn(path + '#token=once'), path)
  assert.equal(safeReturn('/t/north/i/SHOP-1'), '/t/north/i/SHOP-1')
  for (const candidate of ['https://other.invalid/', '//other.invalid/', '/t/x/../../login', '/reset', null]) {
    assert.equal(safeReturn(candidate), undefined)
  }
  assert.equal(tenantUrl('north'), '/t/north/home')
  assert.equal(workspacePath({ id: 'one/two' }, '/members'), '/api/v1/tenants/one%2Ftwo/members')
})
