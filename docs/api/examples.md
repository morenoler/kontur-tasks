# Примеры запросов и ответов

[OpenAPI 3.1](openapi.json) · [Справочник прав](../permissions.md) · [Интеграционная проверка примеров](../../tests/integration/http-examples.test.ts)

## Подготовка

Используйте пустую локальную установку с набором `smoke`. На рабочей базе этот сценарий выполнять нельзя. Во всех парах показаны запрос и значимые поля ответа. Стандартные транспортные заголовки, часть данных пользователя и служебные поля опущены. Двойными фигурными скобками обозначены значения, которые нужно подставить в своём сеансе.

| Обозначение | Источник |
| --- | --- |
| `host`, `origin` | Хост с портом и полный разрешённый источник приложения, например `127.0.0.1:3000` и `http://127.0.0.1:3000` |
| `password` | Локальный профиль Анны, см. [подготовку](../../README.md#учётные-записи) |
| `session`, `csrf` | Значение cookie `kontur_session` и поле `csrf_token` ответа на вход |
| `north`, `south` | Идентификаторы организаций из `tenants` в соответствующих сеансах |
| `shop`, `bug` | Идентификатор проекта SHOP и типа Bug в этом проекте |
| `ivan`, `anna` | Идентификаторы участников North |
| `issue` | Значение `id` в первом ответе на создание задачи |

Веб-клиент отправляет cookie для своей установки автоматически. Для изменения данных передайте `Origin`, `X-CSRF-Token` и новый `Idempotency-Key`. При повторе после потери ответа сохраните прежний ключ и исходные параметры. Для версионной операции скопируйте `ETag` вместе с кавычками в `If-Match`. Значения ключей ниже воспроизводимы на чистой тестовой базе. В клиентском приложении создавайте их заново для каждого нового действия.

## Вход и создание задачи

~~~http
POST /api/v1/auth/login HTTP/1.1
Host: {{host}}
Origin: {{origin}}
Content-Type: application/json

{"email":"anna@north.test","password":"{{password}}"}
~~~

~~~http
HTTP/1.1 200 OK

{"user":{"id":"{{anna}}","email":"anna@north.test"}}
~~~

Сохраните cookie и токен только на время сеанса. Получить текущий профиль и список доступных организаций повторно можно через `GET /api/v1/me`. Выберите North. Найдите проект по ключу без учёта регистра.

~~~http
GET /api/v1/tenants/{{north}}/projects?limit=1&q=shop HTTP/1.1
Host: {{host}}
Cookie: kontur_session={{session}}
~~~

~~~http
HTTP/1.1 200 OK

{"data":[{"id":"{{shop}}","key":"SHOP"}],"has_more":false,"next_cursor":null}
~~~

Параметр `q` ищет в ключе и названии доступных проектов. Длина запроса после удаления пробелов по краям составляет от 1 до 160 символов. Для списка без фильтра опустите `q`. Символы `%` и `_` воспринимаются буквально. Закодируйте значение для передачи в URL. Точное совпадение ключа идёт первым, затем проекты сортируются по названию и идентификатору. Для продолжения передайте `next_cursor` как `cursor` вместе с теми же параметрами. Для поиска в архиве начните новую выборку с `archived=true`.

Создайте первую задачу в SHOP.

~~~http
POST /api/v1/tenants/{{north}}/projects/{{shop}}/issues HTTP/1.1
Host: {{host}}
Origin: {{origin}}
Cookie: kontur_session={{session}}
X-CSRF-Token: {{csrf}}
Idempotency-Key: docs-create-0001
Content-Type: application/json

{"type_id":"{{bug}}","summary":"Чек приходит дважды","assignee_id":"{{ivan}}"}
~~~

~~~http
HTTP/1.1 201 Created
ETag: "1"

{"id":"{{issue}}","key":"SHOP-42","version":1,"status":{"code":"TODO"},"assignee_id":"{{ivan}}"}
~~~

Повторите последний запрос без изменений. Сервер вернёт тот же `id`, ключ задачи и версию. Если текст поменялся, а ключ остался прежним, сервер отклонит команду.

~~~http
POST /api/v1/tenants/{{north}}/projects/{{shop}}/issues HTTP/1.1
Host: {{host}}
Origin: {{origin}}
Cookie: kontur_session={{session}}
X-CSRF-Token: {{csrf}}
Idempotency-Key: docs-create-0001
Content-Type: application/json

{"type_id":"{{bug}}","summary":"Другая задача","assignee_id":"{{ivan}}"}
~~~

~~~http
HTTP/1.1 409 Conflict

{"code":"KEY_REUSED"}
~~~

## Изменение и конфликт версий

~~~http
PATCH /api/v1/tenants/{{north}}/issues/{{issue}} HTTP/1.1
Host: {{host}}
Origin: {{origin}}
Cookie: kontur_session={{session}}
X-CSRF-Token: {{csrf}}
Idempotency-Key: docs-edit-0001
If-Match: "1"
Content-Type: application/json

{"description":"После одной оплаты приходят два письма."}
~~~

~~~http
HTTP/1.1 200 OK
ETag: "2"

{"id":"{{issue}}","version":2,"description":"После одной оплаты приходят два письма."}
~~~

В другой вкладке ещё видна версия 1. Даже с новым ключом повтора записать поверх версии 2 нельзя.

~~~http
PATCH /api/v1/tenants/{{north}}/issues/{{issue}} HTTP/1.1
Host: {{host}}
Origin: {{origin}}
Cookie: kontur_session={{session}}
X-CSRF-Token: {{csrf}}
Idempotency-Key: docs-edit-0002
If-Match: "1"
Content-Type: application/json

{"description":"Текст из старой вкладки"}
~~~

~~~http
HTTP/1.1 412 Precondition Failed

{"code":"STALE_VERSION"}
~~~

Заново прочитайте задачу и сравните тексты. Предложите пользователю подтвердить объединённое значение перед отправкой новой команды.

~~~http
GET /api/v1/tenants/{{north}}/issues/{{issue}} HTTP/1.1
Host: {{host}}
Cookie: kontur_session={{session}}
~~~

~~~http
HTTP/1.1 200 OK
ETag: "2"

{"id":"{{issue}}","key":"SHOP-42","version":2,"description":"После одной оплаты приходят два письма."}
~~~

## Проверка полномочий

В отдельном сеансе Елены из North подставьте её собственные `elena_session` и `elena_csrf`. Елена может прочитать задачу. У неё нет полномочий менять назначение.

~~~http
PATCH /api/v1/tenants/{{north}}/issues/{{issue}} HTTP/1.1
Host: {{host}}
Origin: {{origin}}
Cookie: kontur_session={{elena_session}}
X-CSRF-Token: {{elena_csrf}}
Idempotency-Key: docs-assign-0001
If-Match: "2"
Content-Type: application/json

{"assignee_id":"{{anna}}"}
~~~

~~~http
HTTP/1.1 403 Forbidden

{"code":"FORBIDDEN"}
~~~

В организации South войдите под Павлом и подставьте `pavel_session`. Оставьте UUID задачи из North. Наличие в South собственной задачи с ключом SHOP-42 не даёт доступа к чужой записи.

~~~http
GET /api/v1/tenants/{{south}}/issues/{{issue}} HTTP/1.1
Host: {{host}}
Cookie: kontur_session={{pavel_session}}
~~~

~~~http
HTTP/1.1 404 Not Found

{"code":"NOT_FOUND"}
~~~

Чтобы найти доступную запись по ключу в South, используйте `GET /api/v1/tenants/{{south}}/issues/by-key/SHOP-42` в том же сеансе. В ответе придёт другой идентификатор. При диагностике ошибок сопоставляйте `trace_id` ответа с журналом сервера. Не передавайте коллегам токены или cookie.

Для воспроизведения всех пар в отдельной временной БД запустите из корня репозитория с подготовленным `.env.test` следующую команду.

~~~sh
node --env-file=.env.test --import tsx --test tests/integration/http-examples.test.ts
~~~
