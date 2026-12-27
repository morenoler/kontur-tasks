# Контур задач

Приложение для работы над проектами и задачами нескольких независимых организаций. Репозиторий следует [ТЗ версии 1.0](docs/spec.md). Фактическое состояние показывает [журнал](docs/progress.md) и команда `pnpm coverage:spec --summary`. Порядок приёмки описан в [руководстве разработчика](docs/runbooks/implementation.md).

## Подготовка

Понадобятся Node.js 24.10 или новее в пределах версии 24, pnpm 10.32.1 и Docker Compose v2 либо Windows x64. В свежей копии выполните команды из корня проекта.

~~~sh
pnpm install --frozen-lockfile
pnpm env:init --profile local
pnpm env:init --profile test
~~~

Команды создают приватные `.env` и `.env.test` с разными именами БД. Можно заранее скопировать `.env.example` в `.env`, заполнить свои параметры и затем запустить инициализацию. Существующие непустые значения сохраняются. Пароли одного локального кластера должны совпадать в обоих файлах.

### Основной запуск с Docker

~~~sh
docker compose up -d --wait
pnpm db:migrate
pnpm db:seed --fixture smoke
pnpm dev
~~~

Сервисы запущены только на локальных адресах. В браузере откройте [веб-клиент](http://127.0.0.1:3000). Для почты используйте [Mailpit](http://127.0.0.1:8025). Файлы хранит [RustFS](https://docs.rustfs.com/en/installation/container/docker). Антивирус запускается отдельно командой `docker compose --profile files up -d --wait`. Остановка инфраструктуры с сохранением томов выполняется командой `docker compose down`.

### Windows без Docker

~~~powershell
pnpm db:local start
pnpm db:migrate
pnpm db:seed --fixture smoke
pnpm dev
~~~

`db:local` и Compose используют один порт, выберите один способ запуска. Локальный кластер PostgreSQL 17 хранит данные в `.local/pgdata` и слушает 127.0.0.1 на порту 55432. При первом запуске из каталога с кириллицей инициализатор временно назначает свободную букву папке проекта. В рабочем режиме эта привязка уже снята. Останавливайте кластер через `pnpm db:local stop`. Для разработки без SMTP задайте `MAIL_MODE=file`. На этом этапе локальный режим даёт доступ к веб-клиенту, API и БД. Внешние адаптеры требуют отдельно запущенных сервисов.

## Учётные записи

Локальный набор smoke создаёт две организации и сгенерированные профили. Данные для входа хранятся только в `.local/dev-accounts.json` на этой машине. В рабочей среде создайте первого владельца интерактивной командой `pnpm admin:create`. Подробнее в [инструкции администратора](docs/runbooks/accounts.md).

## Контроль

`pnpm dev` запускает Vite, HTTP API и отдельный рабочий процесс. Запросы к `/api` и `/health` идут через один origin. Сохраните окно терминала открытым до завершения работы. Для остановки нажмите Ctrl+C.

- [Проверка процесса](http://127.0.0.1:3000/health/live) сообщает `live`.
- [Готовность к запросам](http://127.0.0.1:3000/health/ready) сообщает `ready`, если версия миграций совпадает и роль приложения безопасна.
- Контракты находятся в [OpenAPI 3.1](docs/api/openapi.json). Обновлять схемы и типы следует командой `pnpm openapi`.

~~~sh
pnpm lint
pnpm typecheck
pnpm test:unit
pnpm test:integration
pnpm test:contract
pnpm test:e2e --milestone M0
pnpm test:e2e --milestone M1
pnpm test:e2e --milestone M2 --partial
pnpm coverage:code
pnpm test:restore
pnpm build
pnpm coverage:spec --check
~~~

Браузерные проверки по умолчанию используют Chromium из Playwright либо установленный Edge или Chrome на Windows. Для воспроизведения CI установите все три движка командой `pnpm exec playwright install chromium firefox webkit`. Повторите команды с параметрами `--browser firefox` и `--browser webkit`. После свежего `pnpm build` параметр `--reuse-build` позволяет проверять одну и ту же сборку. Абсолютный путь к локальному Chromium можно передать в PLAYWRIGHT_EXECUTABLE_PATH. Флаг `--partial` запускает реализованные сценарии M2. Для полной приёмки этапа по-прежнему требуется закрыть все пункты его реестра.

Для интеграционных проверок, покрытия сервера и теста восстановления нужны утилиты `pg_dump` и `pg_restore` PostgreSQL 17. Укажите путь к их каталогу в `PG_BIN` или используйте варианты из [инструкции восстановления](docs/runbooks/restore.md). Пакет встроенной БД Windows поставляется без этих утилит.

Интеграционные проверки создают одноразовые базы с уникальными именами и используют только профиль test. Выделите для проверки тот же PostgreSQL 17 и администратора с правом создания базы. `pnpm start` запускает собранный сервер вместе со статическим клиентом. Для локальной проверки сборки задайте WEB_ORIGIN, совпадающий с адресом браузера. В production обязателен HTTPS. Запускайте worker отдельно.

## Справка

- [Безопасная конфигурация и выпуск](docs/runbooks/operations.md)
- [Базы, изоляция и миграции](docs/runbooks/database.md)
- [Обработка событий и повторов](docs/runbooks/worker.md)
- [Резервные копии и восстановление](docs/runbooks/restore.md)
- [Лимиты запросов](docs/runbooks/limits.md)
- [Логи и метрики](docs/runbooks/observability.md)
- [Архитектурные решения](docs/decisions/0001-runtime.md)
- [Пакеты работ и критерии приёмки](docs/runbooks/implementation.md)
