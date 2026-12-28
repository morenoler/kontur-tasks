import { test, expect } from '@playwright/test'
import { checkPage } from './accessibility.js'
import { btn, configure, openMode, generate, setup, home } from './m6-ai-helpers.js'
import { preparePortfolio } from './m6-portfolio-helpers.js'

test('Q1-08 B2-05 S4-06: доступность портфеля, блокирующих задач и ответа команды', async ({
  page,
}, info) => {
  test.setTimeout(110000)
  const f = await preparePortfolio(page, 'YPL')
  await page.setViewportSize(
    info.project.name === 'mobile' ? { width: 360, height: 800 } : { width: 720, height: 450 },
  )
  await f.createPeriod()
  const team = page.getByRole('article', { name: f.secondTeam.name })
  await expect(team.getByRole('link', { name: f.blocker.key })).toBeVisible()
  await checkPage(page)
  const decide = btn(team, 'Дать ответ')
  await decide.press('Enter')
  await expect(f.dialog.getByRole('radio', { name: 'Отклонить план' })).toBeVisible()
  await checkPage(page)
  await page.keyboard.press('Escape')
  await expect(f.dialog).toHaveCount(0)
  await expect(decide).toBeFocused()
})

test('Q1-08 B2-05 X4-01 X4-02: доступность настройки модели и ручного выбора предложений', async ({
  page,
}, info) => {
  test.setTimeout(110000)
  const f = await setup(page, 'YAM')
  await page.setViewportSize(
    info.project.name === 'mobile' ? { width: 360, height: 800 } : { width: 720, height: 450 },
  )
  await configure(f.call)
  await page.goto(home)
  await page.getByRole('link', { name: 'Модель и расходы' }).press('Enter')
  await expect(page.getByLabel('Модель', { exact: true })).toBeVisible()
  await checkPage(page)
  await configure(f.call, f.project.id)
  try {
    await openMode(page, f.project.id, 'Разбор заметок')
    await page.getByLabel('Заметки встречи').fill('Проверить адрес, договор, регион, оплату и уведомления.')
    await checkPage(page)
    await generate(page)
    const choice = page.getByRole('checkbox', { name: 'Выбрать предложение 2', exact: true })
    await choice.press('Space')
    await expect(choice).toBeChecked()
    await expect(btn(page, 'Подтвердить выбранное · 1')).toBeEnabled()
    await checkPage(page)
  } finally {
    await configure(f.call)
  }
})
