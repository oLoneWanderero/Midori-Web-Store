# Backend

Серверная часть магазина на FastAPI: REST API, бизнес-логика и работа с PostgreSQL.

## Окружение

Используется Python **3.14.6**, закрепленный в `.python-version` и `pyproject.toml`.
Виртуальное окружение `.venv` находится в корне репозитория и не хранится в Git.

Рабочие зависимости: FastAPI, Pydantic Settings, SQLAlchemy 2, psycopg 3,
Alembic и Uvicorn. Инструменты разработки: pytest, HTTPX2, Ruff, mypy и pip-tools.
Прямые зависимости заданы в `pyproject.toml`; точные версии всех зависимостей
и хеши пакетов записаны в `requirements.lock` и `requirements-dev.lock`.
Второй файл включает рабочие зависимости и инструменты разработки.

### Установка на Windows

Из корня репозитория:

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe --version
.\.venv\Scripts\python.exe -m pip install --require-hashes -r backend/requirements-dev.lock
```

Версия установленного Python должна совпадать с `backend/.python-version`.
Активация окружения не обязательна: команды используют его интерпретатор явно.
Для установки только рабочих зависимостей используется `backend/requirements.lock`.

Для Python 3.14.6 на Windows x64 используются `requirements.lock` и
`requirements-dev.lock`; для Linux-контейнеров — `requirements-linux.lock` и
`requirements-dev-linux.lock`. Linux-файлы разрешаются внутри закрепленного образа
Python с ограничениями из Windows-файлов: общие пакеты сохраняют одинаковые версии,
а зависимости конкретной платформы могут отличаться.

## Запуск API

Из корня репозитория:

```powershell
Set-Location backend
../.venv/Scripts/python.exe -m app
```

Сервер доступен по `http://127.0.0.1:8000`. В development и test документация
находится на `/docs`, схема — на `/openapi.json`. В production оба адреса отключены.
Остановка — `Ctrl+C`. Перед запуском настройте `DATABASE_URL` по инструкции ниже.
Бизнес-маршруты еще не добавлены: `/` возвращает 404. OpenAPI описывает проверки
`/api/v1/health/live` и `/api/v1/health/ready`.

### Настройки окружения

Для локальных настроек можно скопировать корневой `.env.example` в `.env`,
если этот файл еще не создан. `DATABASE_URL` обязателен; у остальных настроек есть значения по умолчанию.
Путь к `.env` определяется относительно репозитория и не зависит от рабочего каталога.
Переменные процесса имеют приоритет над `.env`; после изменения нужен перезапуск.
`.env` исключен из Git. Пароли и токены не записывают в исходный код или шаблон.

| Переменная | По умолчанию | Допустимые значения |
| --- | --- | --- |
| `ENVIRONMENT` | `development` | `development`, `test`, `production` |
| `APP_HOST` | `127.0.0.1` | IPv4 или IPv6 адрес для привязки сервера |
| `APP_PORT` | `8000` | Целое число от 1 до 65535 |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL` |
| `DATABASE_URL` | Обязателен | `postgresql+psycopg://user:password@host:port/database` |
| `DB_POOL_SIZE` | `5` | Число постоянных соединений, от 1 до 50 |
| `DB_MAX_OVERFLOW` | `5` | Дополнительные соединения, от 0 до 50 |
| `DB_POOL_TIMEOUT` | `10` | Ожидание соединения из пула, от 1 до 120 секунд |
| `DB_CONNECT_TIMEOUT` | `5` | Установление соединения, от 1 до 60 секунд |
| `CORS_ORIGINS` | `[]` | JSON-массив origins: схема, хост и порт; без пути, параметров, учетных данных и `*` |
| `TRUSTED_HOSTS` | `["localhost","127.0.0.1","[::1]"]` | Непустой JSON-массив хостов без схемы и порта; допускается `*.example.com`, отдельный `*` запрещен |

Пример переопределения порта в PowerShell перед запуском:

```powershell
$env:APP_PORT = "8001"
../.venv/Scripts/python.exe -m app
```

Неверные настройки останавливают запуск. Сообщение содержит названия проблемных полей
без их значений. URL хранится в `SecretStr` и скрывается при отображении настроек.
Переменные `POSTGRES_*` предназначены для настройки сервера БД и локального Compose;
при запуске через `python -m app` используется `DATABASE_URL`. Настройки сессий и следующих функций
в `.env.example` пока зарезервированы.

## Доступ из браузера и допустимые хосты

В корневом `.env` настройте JSON-массивы:

```dotenv
CORS_ORIGINS=["http://localhost:5173","http://127.0.0.1:5173"]
TRUSTED_HOSTS=["localhost","127.0.0.1","[::1]"]
```

Origin включает схему и порт: `localhost` и `127.0.0.1`, а также разные порты — разные
origins. Пустой `CORS_ORIGINS` не предоставляет браузерам доступ с другого origin.
Для другого адреса frontend добавьте его явно. У trusted hosts порт не указывают;
для IPv6 нужны квадратные скобки. В production укажите фактические адреса сайта и API.
Разрешение всех origins или hosts через отдельный `*` не поддерживается.

CORS разрешает cookies, основные методы REST, заголовки `Content-Type`, `X-CSRF-Token`,
`Idempotency-Key`, `X-Request-ID`; браузеру доступен ответный `X-Request-ID`.
Проверка Host происходит до CORS, включая preflight: неизвестный хост получает 400
и не достигает API. Отклоненные preflight также возвращают 400. Эти протокольные
ответы Starlette содержат краткий текст; ошибки маршрутов API используют общий JSON.
Request ID и запись в журнале присутствуют в обоих случаях. Для разрешенного origin
заголовки CORS сохраняются на ошибках API, включая необработанные исключения с 500.

CORS ограничивает чтение ответа браузером, а не исполнение запроса: обычный запрос
от неизвестного origin может достичь API. Проверки сессии, прав и CSRF реализуются
отдельно в BE-02. Порядок middleware описан в
[документации Starlette](https://www.starlette.io/middleware/#corsmiddleware).

## Локальный запуск в Docker Compose

Нужен запущенный Docker Desktop с Linux-контейнерами. В корне репозитория создайте
`.env` из `.env.example`, если он отсутствует, и задайте непустой `POSTGRES_PASSWORD`.
Пароль указывают как обычное значение dotenv; специальные символы при необходимости
заключают в одинарные кавычки. Контейнерная команда сама кодирует его для URL.
`POSTGRES_USER` и `POSTGRES_DB` по умолчанию равны `midori`.

Из корня репозитория:

```powershell
docker compose config --quiet
docker compose up --build --wait backend
```

Compose запускает PostgreSQL 18.6, ожидает его healthcheck, выполняет отдельный
сервис `migrate` с `upgrade head` и запускает API только после успешных миграций.
Healthcheck API проверяет readiness. Backend и миграции работают без прав root.
Версии и digest образов Python и PostgreSQL закреплены. Frontend запускается
своей обычной командой Vite на порту 5173.

API доступен по `http://127.0.0.1:8000`, БД — по `127.0.0.1:5433`.
Порты опубликованы только на loopback; установленные службы PostgreSQL не меняются.
Внутри контейнеров БД доступна по `postgres:5432`; `DATABASE_URL` формируется из
`POSTGRES_*`, поэтому значение `DATABASE_URL` для запуска на Windows не используется.
`APP_PORT` и `POSTGRES_PORT` в `.env` меняют опубликованные порты;
внутренний порт API всегда 8000, БД — 5432. Чтобы подключить Python на Windows
к контейнерной БД, задайте его `DATABASE_URL` с хостом `127.0.0.1` и портом 5433.

Данные хранятся в именованном volume `postgres-data`, смонтированном в
`/var/lib/postgresql` — каталог данных для официального образа PostgreSQL 18.
Изменение пароля в `.env` не меняет пароль уже созданной роли в volume;
меняйте его в самой БД. Детали описаны в
[документации образа PostgreSQL](https://hub.docker.com/_/postgres).

```powershell
docker compose ps --all
docker compose logs backend migrate
docker compose down
```

`down` останавливает контейнеры и сохраняет БД. Флаг `--volumes` удаляет данные
и применяется только при намеренном сбросе локальной базы.

Проверки в отдельном Linux-образе, включая тесты на PostgreSQL:

```powershell
docker compose --profile checks build checks
docker compose --profile checks run --rm checks
```

Образ `checks` содержит инструменты разработки; образ API — только рабочие
зависимости. Тесты создают и удаляют собственные базы `midori_test_*`;
таблицы приложения не изменяют. `.dockerignore` пропускает только исходники и
необходимые файлы: `.env`, обе `.venv`, кеши и сборки не попадают в контекст.
Порядок запуска основан на [условиях depends_on Compose](https://docs.docker.com/compose/how-tos/startup-order/).

## PostgreSQL и миграции

Перед подключением к установленной PostgreSQL можно использовать локальный Compose,
описанный ниже: он самостоятельно создает базу и пользователя внутри контейнера.

Работа с БД проверена на PostgreSQL **18.6**. Используется синхронный драйвер psycopg 3.
Создайте отдельную базу и пользователя проекта через PostgreSQL. Например, в psql
под учетной записью с правами создания роли и базы:

```text
CREATE ROLE midori LOGIN;
\password midori
CREATE DATABASE midori OWNER midori;
```

Команда `\password` запрашивает пароль без сохранения его в тексте SQL-команды.
В корневом `.env` укажите фактические учетные данные и адрес сервера:

```dotenv
DATABASE_URL="postgresql+psycopg://midori:<URL-encoded-password>@127.0.0.1:5432/midori"
```

Замените `<URL-encoded-password>` своим паролем. Специальные символы пароля
должны быть URL-кодированы, например `@` → `%40`, `%` → `%25`. Пароль не оставляют пустым.
Приложение не создает базу или пользователя автоматически.

Из каталога `backend`:

```powershell
../.venv/Scripts/python.exe -m app.management.migrate upgrade head
../.venv/Scripts/python.exe -m app.management.migrate current
../.venv/Scripts/python.exe -m app.management.migrate check
```

`upgrade head` применяет миграции, `current` показывает текущую ревизию,
`check` проверяет отсутствие расхождений моделей и схемы. Команда возвращает ненулевой
код при ошибке; в лог попадает тип ошибки без URL, параметров SQL и текста исключения.
Откат последней миграции и повторное применение:

```powershell
../.venv/Scripts/python.exe -m app.management.migrate downgrade -1
../.venv/Scripts/python.exe -m app.management.migrate upgrade head
```

Откат выполняют на тестовой базе или после проверки резервной копии и последствий
конкретной миграции. Миграции запускаются отдельно от API, один раз перед новой версией.

Первая ревизия `0001_baseline` задает начало истории; Alembic создает служебную таблицу
`alembic_version`. Предметные таблицы пока отсутствуют и добавляются в эпиках пользователей
и каталога. `downgrade -1` на этой ревизии возвращает состояние `base` с пустой таблицей версий.
`Base.metadata` и реестр `app/models/__init__.py` используются для дальнейшей генерации миграций.

### Сессии и транзакции

Приложение создает один engine и фабрику `Database.sessions` при запуске жизненного цикла,
освобождает пул при остановке. Первое сетевое соединение устанавливается при запросе к БД;
доступность сервера не проверяется при создании engine. Проверка readiness выполняет запрос к БД.
На соединении установлена часовая зона UTC, включены `pool_pre_ping` и скрытие параметров SQL.

`get_session` передает отдельный синхронный `Session` каждому запросу и закрывает его
при успехе и исключении. Закрытие откатывает незавершенную транзакцию. Подтверждение
записи явно выполняет сервис через `session.begin()` или `session.commit()`.
Маршруты с синхронными запросами к БД объявляются обычными `def`.

## Проверки работоспособности

Оба маршрута доступны без авторизации, в том числе в production. Ответы имеют
`Cache-Control: no-store`, чтобы результат проверки не сохранялся в кеше.

| Маршрут | Что проверяет | Ответ |
| --- | --- | --- |
| `GET /api/v1/health/live` | API принимает и обрабатывает запрос | `200`, `{"status":"ok"}` |
| `GET /api/v1/health/ready` | PostgreSQL выполняет `SELECT 1` через сессию приложения | `200`, `{"status":"ok"}` |
| `GET /api/v1/health/ready` при отказе БД | Ошибку подключения или ожидания соединения из пула | `503`, ошибка `UNAVAILABLE` в общем формате |

Liveness не обращается к БД. Ее используют для проверки самого процесса API;
readiness — для решения, может ли экземпляр обрабатывать запросы с БД.
Readiness выполняется в рабочем потоке и закрывает сессию после каждой проверки.
После восстановления соединения или освобождения пула следующий успешный запрос
возвращает 200. Ожидание пула регулирует `DB_POOL_TIMEOUT`, подключение — `DB_CONNECT_TIMEOUT`.
Состояние схемы проверяют отдельно командой миграций `check`.

Пример обращения после запуска API:

```powershell
Invoke-RestMethod http://127.0.0.1:8000/api/v1/health/live
Invoke-RestMethod http://127.0.0.1:8000/api/v1/health/ready
```

Ответы не раскрывают URL, имя базы, пользователя, пароль или текст исключения.
При отказе readiness в JSON-лог записывается событие `database_unavailable`
с типом исключения; журнал запроса содержит HTTP-статус 503.

## Ошибки API и идентификатор запроса

Каждый HTTP-запрос получает новый UUID, созданный сервером. Он возвращается
в заголовке `X-Request-ID` при успехе и ошибке и записывается в журнал запроса.
Входящий `X-Request-ID` не используется. Этот идентификатор служит для поиска
запроса в логах и не заменяет ключ идемпотентности оформления заказа.

Ошибки возвращаются как JSON с обязательными `error.code`, `error.message`,
`error.details` и `request_id`. Если дополнительных сведений нет, `details` равен `{}`.
`request_id` в теле совпадает с заголовком ответа. Ошибки имеют `Cache-Control: no-store`.

Пример ошибки проверки формы:

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Проверьте поля запроса.",
    "details": {"fields": {"quantity": "INVALID", "password": "REQUIRED"}}
  },
  "request_id": "10000000-0000-4000-8000-000000000001"
}
```

| HTTP-статус | Код | Значение |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | Некорректный запрос |
| 401 | `AUTH_REQUIRED` | Необходим вход |
| 403 | `FORBIDDEN` | Недостаточно прав |
| 404 | `NOT_FOUND` | Ресурс не найден, включая неизвестный маршрут |
| 405 | `METHOD_NOT_ALLOWED` | Метод не поддерживается; сохраняется заголовок `Allow` |
| 409 | `CONFLICT` | Конфликт данных |
| 422 | `VALIDATION_ERROR` | Ошибки параметров или тела запроса |
| 429 | `RATE_LIMITED` | Слишком много запросов |
| 500 | `INTERNAL_ERROR` | Неизвестная ошибка или некорректный серверный ответ |
| 503 | `UNAVAILABLE` | Временная недоступность, включая отказ readiness |

Остальные HTTP-ошибки клиента получают код `HTTP_ERROR`, ошибки сервера —
`INTERNAL_ERROR`. Существующие HTTP-статусы и служебные заголовки, например
`WWW-Authenticate` и `Retry-After`, сохраняются.

Валидация возвращает в `details.fields` только объявленные имена полей верхнего
уровня и коды `REQUIRED`, `TOO_SHORT`, `TOO_LONG` или `INVALID`. Ошибки вложенных
данных привязываются к их полю верхнего уровня. Неизвестные поля, динамические
ключи словарей, введённые значения, сообщения валидаторов и содержимое JSON
не отражаются в ответе. Для ошибки всего тела `fields` может быть пустым.

Для ожидаемой ошибки бизнес-сервис использует `app.core.errors.ApiError` с HTTP-статусом,
публичным кодом, сообщением и необязательными деталями. В эти поля нельзя помещать
исходный ввод, секреты или текст исключений. `HTTPException.detail` клиенту не передаётся;
для такого исключения используются стандартные безопасные сообщения.
Неизвестные исключения возвращают безопасный 500 во всех окружениях.
Если потоковый ответ уже отправлен, заменить его JSON-ошибкой нельзя; сбой записывается
в журнал с исходным request ID. Схемы ошибок и заголовок описаны в OpenAPI.

### Логи

Команда `python -m app` настраивает JSON-логи в stdout. Каждая строка содержит время
UTC, уровень и событие. Запросы дополнительно содержат метод, шаблон маршрута,
HTTP-статус, длительность в миллисекундах и `request_id`. Для неизвестного маршрута
`route` равен `null`. Событие отказа readiness содержит тот же `request_id`.
События запуска и остановки содержат название окружения.

```json
{"timestamp":"2026-10-08T05:00:00+00:00","level":"INFO","event":"request_completed","method":"GET","route":"/docs","status":200,"duration_ms":1.25,"request_id":"10000000-0000-4000-8000-000000000001"}
```

Логи не содержат исходный URL, параметры поиска, адрес клиента, заголовки, cookie,
тела запросов и ответов. При ошибке записывается только тип исключения, без его текста
и traceback. Форматтер пропускает только поля известных событий; свободный текст,
аргументы и произвольные дополнительные поля не выводятся. Сообщения Uvicorn
представлены событием `server_log` с уровнем; встроенный access log отключен.
Для сохранения этой настройки сервер запускают через `python -m app`.

## Локальные проверки

Общая команда из корня репозитория:

```powershell
.\.venv\Scripts\python.exe backend/scripts/check.py
```

Она проверяет версию Python, актуальность OpenAPI, форматирование Ruff, правила Ruff, строгие типы mypy
и запускает pytest. Mypy проверяет приложение, команды разработки, миграции и тесты.
Отсутствие тестов и ошибки проверок завершают команду с ненулевым кодом.

Без `TEST_DATABASE_URL` проверки с маркером `postgres` пропускаются. Это не заменяет
приемку изменений БД. Полный прогон на отдельном временном PostgreSQL, из корня репозитория:

```powershell
.\.venv\Scripts\python.exe backend/scripts/check_postgres.py --postgres-bin D:/PGdb/bin
```

Укажите каталог `bin` своей установки PostgreSQL, содержащий `initdb` и `pg_ctl`.
Команда создает временный кластер с отдельным случайным паролем, привязывает его
к `127.0.0.1` на свободном порту, выполняет все проверки, затем останавливает кластер
и удаляет его временные файлы. Установленная служба PostgreSQL не используется.
Проверяются upgrade пустой БД, downgrade последней миграции, повторный upgrade,
отсутствие расхождений схемы, транзакции и закрытие сессии запроса при исключении.

Для собственного отдельного тестового сервера можно задать `TEST_DATABASE_URL`
перед обычным `scripts/check.py`. Роль должна иметь `CREATEDB`: тесты создают базы
`midori_test_<случайный идентификатор>` и удаляют только созданные ими базы.
Тесты не изменяют таблицы базы, указанной в `TEST_DATABASE_URL`.

Отдельные команды из каталога `backend`:

| Команда | Назначение |
| --- | --- |
| `../.venv/Scripts/python.exe -m ruff format .` | Форматирование кода |
| `../.venv/Scripts/python.exe -m ruff format --check .` | Проверка форматирования |
| `../.venv/Scripts/python.exe -m ruff check .` | Проверка правил кода |
| `../.venv/Scripts/python.exe -m mypy` | Строгая проверка типов |
| `../.venv/Scripts/python.exe -m pytest` | Запуск тестов |
| `../.venv/Scripts/python.exe -m pip check` | Проверка совместимости установленных пакетов |

Настройки инструментов находятся в `pyproject.toml`: отступы 4 пробела,
длина строки 100 символов, Python 3.14, проверка импортов, строгие маркеры
pytest и предупреждения как ошибки. Проверки запускаются локально.

## Экспорт OpenAPI

Из каталога `backend`:

```powershell
../.venv/Scripts/python.exe -m app.management.export_openapi
../.venv/Scripts/python.exe -m app.management.export_openapi --check
```

Первая команда сохраняет детерминированный контракт в `backend/openapi.json`,
вторая проверяет его без записи и завершает работу с ошибкой при расхождении.
Экспорт не читает `.env`, не запускает приложение и не требует работающей PostgreSQL.
Параметр `--output <путь>` позволяет сохранить контракт в другой файл.
Контракт описывает только реализованные маршруты, ответы и общие ошибки API.

После изменения API из каталога `frontend` выполните `npm run api:generate`:
команда экспортирует OpenAPI через корневую `.venv` и создает TypeScript-типы.
Проверка всей цепочки — `npm run api:check`. OpenAPI и сгенерированные типы
коммитятся вместе с изменениями API. Подробнее — [frontend README](../frontend/README.md#контракт-backend-и-генерация-типов).
Страница frontend `/dev/api` в разработке выполняет настоящие запросы к health endpoints,
независимо от режима тестовых данных витрины.

## Обновление зависимостей

После изменения зависимостей в `pyproject.toml`, из каталога `backend`:

```powershell
../.venv/Scripts/python.exe -m piptools compile --output-file requirements.lock pyproject.toml
../.venv/Scripts/python.exe -m piptools compile --extra dev --constraint requirements.lock --output-file requirements-dev.lock pyproject.toml
../.venv/Scripts/python.exe -m pip install --require-hashes -r requirements-dev.lock
../.venv/Scripts/python.exe -m pip check
../.venv/Scripts/python.exe scripts/check.py
```

Чтобы пересмотреть транзитивные версии, к первой команде добавляется `--upgrade`.
Dev-lock использует рабочий lock как ограничение и сохраняет те же рабочие версии.
Lock-файлы генерируются через pip-tools с хешами; вручную их не редактируют.

Linux-файлы обновляют отдельно внутри образа Python 3.14.6 из `Dockerfile`.
В контейнере с каталогом `backend` в качестве рабочего каталога:

```sh
python -m pip install pip-tools==7.6.1 setuptools==84.0.0
python -m piptools compile --constraint requirements.lock --output-file requirements-linux.lock pyproject.toml
python -m piptools compile --extra dev --constraint requirements-dev.lock --constraint requirements-linux.lock --output-file requirements-dev-linux.lock pyproject.toml
```

После обновления выполните сборку обоих образов и проверки Compose.

## Структура

| Каталог | Назначение |
| --- | --- |
| `app/main.py` | Фабрика FastAPI и жизненный цикл приложения |
| `app/__main__.py` | Запуск Uvicorn с настройками и JSON-логами |
| `app/api/v1/` | Публичные и пользовательские маршруты REST API |
| `app/api/v1/health.py` | Проверки процесса API и доступности PostgreSQL |
| `app/api/v1/staff/` | Маршруты для сотрудников |
| `app/api/v1/admin/` | Маршруты администратора |
| `app/models/` | Модели SQLAlchemy |
| `app/schemas/` | Схемы запросов и ответов Pydantic |
| `app/services/` | Бизнес-операции и границы транзакций |
| `app/core/` | Настройки, безопасность, ошибки и логирование |
| `app/core/errors.py`, `app/schemas/errors.py` | Обработчики и публичный формат ошибок API |
| `app/core/request_context.py` | Идентификатор запроса для ответов и логов |
| `app/core/http.py` | Порядок trusted hosts, CORS, обработки ошибок и журнала запросов |
| `app/db/` | Подключение к PostgreSQL и сессии |
| `alembic.ini`, `alembic/env.py` | Настройки и окружение миграций без учетных данных |
| `app/management/migrate.py` | Явное применение, откат и проверка миграций |
| `app/management/container.py` | Контейнерные команды и URL внутренней PostgreSQL |
| `app/management/export_openapi.py`, `openapi.json` | Экспорт и сохраненный контракт реализованного API |
| `app/management/` | Создание администратора, истечение резервов, очистка |
| `alembic/versions/` | Миграции БД |
| `tests/` | Проверки реализованных функций |
| `scripts/` | Локальные команды разработки |
| `Dockerfile`, `.dockerignore` | Образы API и проверок, ограниченный контекст сборки |
| `../compose.yaml` | PostgreSQL, миграции, API и профиль локальных проверок |

## Статус

Реализованы приложение FastAPI, настройки development/test/production, JSON-логи,
подключение PostgreSQL, синхронные сессии и Alembic. Интеграционные проверки используют
настоящую отдельную PostgreSQL. Реализованы liveness и readiness с безопасным ответом
при отказе БД. Ошибки имеют единый JSON-формат; ответы и логи связаны request ID.
Настроены CORS, trusted hosts и локальный Docker Compose с отдельными миграциями.
Добавлены экспорт OpenAPI, генерация TypeScript-типов и проверка настоящего соединения frontend с health endpoints.
BE-01 завершен. Следующий этап — BE-02.1: модели пользователей и сессий.

См. [архитектуру](../docs/architecture.md) и [план](../docs/roadmap.md).
