import { expect, test } from '@playwright/test'

test('X3-04: изоляция каналов stable и preview от рабочей установки в одном браузере', async ({
  baseURL,
  browserName,
  page,
  context,
}) => {
  const local = new URL(baseURL!)
  const origins = ['127.0.0.1', 'stable.localhost', 'preview.localhost'].map(
    (host) => local.protocol + '//' + host + ':' + local.port,
  )
  // В профиле Firefox системный прокси может перехватывать *.localhost.
  // Воспроизводим локальное разрешение DNS для диагностического маршрута.
  if (browserName === 'firefox')
    await page.route('http://*.localhost:*/health/live', async (route) => {
      const response = await page.request.get(local.origin + '/health/live')
      await route.fulfill({ response })
    })
  const cookies = async (origin: string) =>
    (await context.cookies(origin)).filter((c) => c.name === 'kontur_session').map((c) => c.value)
  const open = async (origin: string) => {
    const response = await page.goto(origin + '/health/live')
    expect(response?.status(), origin + ' ' + response?.statusText()).toBe(200)
    expect(new URL(page.url()).origin).toBe(origin)
    return page.evaluate(() => localStorage.getItem('test_marker'))
  }
  for (const origin of origins) {
    expect(await open(origin)).toBeNull()
    expect(await cookies(origin)).toEqual([])
    await context.addCookies([
      {
        url: origin + '/',
        name: 'kontur_session',
        value: new URL(origin).hostname,
        httpOnly: true,
        sameSite: 'Lax',
      },
    ])
    await page.evaluate(() => localStorage.setItem('test_marker', location.hostname))
  }
  for (const origin of origins) {
    const host = new URL(origin).hostname
    expect(await open(origin)).toBe(host)
    expect(await cookies(origin)).toEqual([host])
  }
})
