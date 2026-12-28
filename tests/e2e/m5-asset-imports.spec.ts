import { test, expect } from '@playwright/test'
import type { AssetSchema, AssetSchemaInput, AssetSummary } from '../../packages/contracts/src/assets.js'
import type { OrganizationPolicy } from '../../packages/contracts/src/policy.js'
import { desk, btn, capture } from './m5-service-helpers.js'

test('S3-04: инвентарные снимки, конфликты, повтор, массовое изменение и экспорт', async ({ page }) => {
  test.setTimeout(155000)
  const f = await desk(page, 'IMPT')
  const { me, project, call } = f
  const path = '/organization/grants'
  const original = await call<OrganizationPolicy>(path)
  const enabled = await call<OrganizationPolicy>(
    path,
    'PUT',
    {
      grants: [
        ...original.grants.filter(
          (g) => !(g.action === 'bulk.use' && 'user_id' in g.subject && g.subject.user_id === me.user.id),
        ),
        { action: 'bulk.use', effect: 'ALLOW', subject: { user_id: me.user.id } },
      ],
    },
    original.version,
  )
  try {
    await call(
      '/projects/' + project.id + '/permission-scheme',
      'PUT',
      {
        bindings: [],
        grants: ['asset.write', 'data.export'].map((action) => ({
          action,
          effect: 'ALLOW',
          subject: { user_id: me.user.id },
        })),
      },
      1,
    )
    const input: AssetSchemaInput = {
      project_id: project.id,
      key: f.key,
      name: 'Инвентаризация ' + f.key,
      link_kinds: [],
      types: [
        {
          key: 'Laptop',
          name: 'Ноутбук',
          statuses: ['AVAILABLE', 'REPAIR'],
          attributes: [
            {
              key: 'serial_number',
              name: 'Серийный номер',
              kind: 'TEXT',
              required: true,
              is_unique: true,
              restricted: false,
              options: [],
            },
            {
              key: 'ram_gb',
              name: 'Память',
              kind: 'NUMBER',
              required: false,
              is_unique: false,
              restricted: false,
              options: [],
            },
          ],
        },
      ],
    }
    const schema = await call<AssetSchema>('/asset-schemas', 'POST', input)
    const route = f.path + '/assets?schema=' + schema.id
    const list = async () => (await call<{ data: AssetSummary[] }>('/assets?schema_id=' + schema.id)).data
    await page.goto(route, { waitUntil: 'domcontentloaded' })
    const dialog = page.getByRole('dialog'),
      label = (value: string) => dialog.getByLabel(value, { exact: true })
    const open = () => btn(page, 'Импорт активов').click()
    const preview = () => btn(dialog, 'Проверить изменения').click()
    const close = () => btn(dialog, 'Закрыть').last().click()
    async function apply() {
      const submit = btn(dialog, 'Применить изменения')
      await expect(submit).toBeDisabled()
      await dialog.getByRole('checkbox', { name: /Подтверждаю запись/ }).check()
      await submit.click()
      await expect(dialog.getByText('Завершено', { exact: true })).toBeVisible({ timeout: 30000 })
      await close()
    }
    await open()
    await label('Название источника').fill('Рабочие станции')
    await btn(dialog, 'Добавить источник').click()
    await expect(label('Источник')).not.toHaveValue('')
    const source = await label('Источник').inputValue()
    await btn(dialog, 'Токен источника').click()
    await expect(dialog.getByText(/Только передача снимков/)).toBeVisible()
    await btn(dialog, 'Отмена').click()
    await label('Файл в UTF-8').setInputFiles({
      name: 'inventory.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'external_id,serial_number,ram_gb,other\nPC-01,ab-01,16384,test\nPC-02,cd02,8192,-',
      ),
    })
    await label('Единица в файле · Память').selectOption('MiB')
    await label('Единица в реестре · Память').selectOption('GiB')
    await capture(page, 'inventory-map')
    await preview()
    await expect(dialog.getByText('16 GiB', { exact: true })).toBeVisible()
    await expect(dialog.getByText(/Пропущенные колонки/)).toContainText('other')
    expect(await list()).toHaveLength(0)
    await capture(page, 'inventory-preview')
    await apply()
    await expect(btn(page, 'PC-01')).toBeVisible()
    expect((await list()).map((row) => row.attributes.ram_gb)).toEqual([16, 8])
    await open()
    await label('Источник').selectOption(source)
    await label('Формат файла').selectOption('JSON')
    await label('Содержимое файла').fill(
      JSON.stringify([{ external_id: 'PC-01', serial_number: 'ab01', ram_gb: 16 }]),
    )
    await preview()
    await expect(dialog.getByText(/Все данные актуальны/)).toBeVisible()
    await expect(btn(dialog, 'Применить изменения')).toHaveCount(0)
    await btn(dialog, 'Вернуться к файлу').click()
    await label('Содержимое файла').fill(
      JSON.stringify([
        { external_id: 'DUP1', serial_number: 'ab-39' },
        { external_id: 'DUP2', serial_number: 'AB39' },
      ]),
    )
    await preview()
    await expect(dialog.getByText(/Один серийный номер/)).toHaveCount(2)
    await capture(page, 'inventory-conflict')
    await close()
    const select = page.getByRole('checkbox', { name: 'Выбрать загруженные активы', exact: true })
    await select.check()
    await btn(page, 'Изменить выбранные').click()
    await dialog.getByRole('checkbox', { name: 'Изменить · Статус' }).check()
    await label('Статус').selectOption('REPAIR')
    await preview()
    await apply()
    expect((await list()).map((v) => v.status)).toEqual(['REPAIR', 'REPAIR'])
    await select.check()
    await btn(page, 'Выгрузить активы').click()
    await dialog.getByRole('checkbox', { name: 'Серийный номер', exact: true }).check()
    await label('Формат файла').selectOption('JSON')
    await btn(dialog, 'Подготовить файл').click()
    const result = dialog.getByRole('link', { name: 'Скачать файл' })
    await expect(result).toBeVisible({ timeout: 30000 })
    const download = await page.request.get((await result.getAttribute('href'))!)
    expect(download.status()).toBe(200)
    expect(await download.json()).toMatchObject([
      { 'attr.serial_number': 'AB01', status: 'REPAIR' },
      { 'attr.serial_number': 'CD02', status: 'REPAIR' },
    ])
    await capture(page, 'inventory-export')
    await close()
    await btn(page, 'Снимки и операции').click()
    await expect(dialog.getByRole('button', { name: /Загрузка файла/ })).toHaveCount(3)
  } finally {
    await call(path, 'PUT', { grants: original.grants }, enabled.version)
  }
})
