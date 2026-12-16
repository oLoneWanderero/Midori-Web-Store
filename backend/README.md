# Backend

REST API магазина, складские операции и обработка резервов. Точки входа и правила модулей описаны в [архитектуре](../docs/architecture.md).

## Окружение

Для локальной разработки используйте Python из `.python-version` и одну `.venv` в корне репозитория. Выполните команды установки из корня в PowerShell.

```powershell
py -3.14 -m venv .venv
.\.venv\Scripts\python.exe --version
.\.venv\Scripts\python.exe -m pip install --require-hashes -r backend/requirements-dev.lock
```

Рабочие и тестовые зависимости закреплены в файлах `requirements*.lock`. Файлы без суффикса `-linux` предназначены для Windows x64, `*-linux.lock` — для контейнеров на Linux x86_64.

## Запуск API

Для запуска в контейнерах используйте [общую инструкцию](../README.md#локальный-запуск). Команды ниже запускают только серверную часть с обработчиком резервов. Выполняйте их из корня.

```powershell
docker compose config --quiet
docker compose up --build --wait backend order-expiration
docker compose ps --all
docker compose logs backend order-expiration migrate
```

Для нативного запуска задайте `DATABASE_URL` с драйвером `postgresql+psycopg` и случайный `CSRF_SECRET_KEY` от 32 символов. После [миграций](#postgresql-и-миграции) используйте команду запуска из каталога `backend`.

```powershell
../.venv/Scripts/python.exe -m app
```

Переменные процесса имеют приоритет над корневым `.env`, который читается независимо от рабочего каталога. `POSTGRES_*` задают параметры сервера БД для Compose. В контейнере команда запуска формирует `DATABASE_URL` сама. Полный перечень настроек и значений находится в [шаблоне окружения](../.env.example) и [Settings](app/core/config.py).

API по умолчанию слушает `127.0.0.1:8000`. В `development` и `test` доступны `/docs` и `/openapi.json`. Swagger автоматически подготавливает CSRF перед изменяющими запросами. Для регистрации настройте SMTP, передайте `documents_accepted: true` и подтвердите адрес перед входом. [Вход и регистрация](../docs/auth-api.md) · [Почта](../docs/smtp.md)

### Доступ из браузера

`CORS_ORIGINS` принимает JSON-массив точных адресов со схемой и портом. Адрес Swagger также должен быть разрешён для его изменяющих запросов. `TRUSTED_HOSTS` принимает имена хостов без порта, для IPv6 используются квадратные скобки. `localhost` и `127.0.0.1` различаются для браузера.

Host проверяется до CORS. Отклонённый Host и ошибочный preflight получают текстовый ответ Starlette с кодом 400. Маршруты API возвращают общий JSON-формат ошибки. Допустимый CORS-origin получает заголовки также при ошибке 500. [Защита браузерных запросов](../docs/browser-security.md)

## PostgreSQL и миграции

Compose выполняет `upgrade head` отдельным сервисом `migrate`. Код и миграции находятся в образе backend. Для нового кода используйте запуск с `--build`.

Для применения и проверки миграций используйте команды из `backend`.

```powershell
../.venv/Scripts/python.exe -m app.management.migrate upgrade head
../.venv/Scripts/python.exe -m app.management.migrate current
../.venv/Scripts/python.exe -m app.management.migrate check
```

Для проверки отката на тестовой базе используются `downgrade -1` и повторный `upgrade head`. Настройки соединения читает приложение, файл `alembic.ini` их не хранит. [Модели и ограничения БД](../docs/database.md) · [Наполнение и планы запросов](../docs/catalog-data.md)

### Первый администратор

Compose читает `ADMIN_EMAIL`, `ADMIN_PASSWORD` и `ADMIN_NAME`. Для нативной инициализации из окружения используйте `python -m app.management.bootstrap_admin`. Интерактивная команда `python -m app.management.create_admin` читает пароль скрыто. В Compose её запускают внутри контейнера backend.

```powershell
docker compose exec backend python -m app.management.container create-admin
```

Команды инициализации предназначены для первого администратора. Роли существующих пользователей меняются через административный интерфейс.

### Очистка просроченных сессий

Из каталога `backend` можно запустить `python -m app.management.cleanup_sessions`. Параметр `--batch-size` задаёт размер пакета от 1 до 10 000, по умолчанию 1000. Операция фиксирует пакеты отдельно и пропускает занятые строки. Ту же команду можно выполнить в контейнере.

```powershell
docker compose exec -T backend python -m app.management.container cleanup-sessions
```

### Истечение резервов

`order-expiration` обрабатывает просроченные резервы. Разовый проход запускается с `--once`.

```powershell
docker compose run --rm order-expiration python -m app.management.container expire-orders --once
```

При нативном запуске используйте `python -m app.management.expire_orders` с тем же `--once` для одиночного прохода. [Правила истечения](../docs/staff-orders-api.md#worker-истечения)

## Проверки работоспособности

- `GET /api/v1/health/live` отвечает без обращения к БД.
- `GET /api/v1/health/ready` проверяет соединение с PostgreSQL и возвращает 503 при недоступности базы. Состояние миграций, worker и SMTP проверяется отдельно.

Ошибки API имеют поля `error.code`, `error.message` и необязательное `error.details`. Для диагностики используйте `X-Request-ID` из ответа и соответствующую запись JSON-журнала. Журнал содержит шаблон маршрута и результат запроса, а также идентификатор запроса.

## Локальные проверки

Запускайте общие проверки из корня проекта.

```powershell
.\.venv\Scripts\python.exe backend/scripts/check.py
.\.venv\Scripts\python.exe backend/scripts/check_postgres.py --postgres-bin D:/PGdb/bin
```

Первая команда выполняет проверку форматирования и правил Ruff, строгую типизацию mypy и pytest. Без `TEST_DATABASE_URL` тесты с маркером `postgres` пропускаются. Вторая команда создаёт временный кластер PostgreSQL на свободном локальном порту, выполняет полный набор и останавливает кластер. Укажите каталог с `initdb` и `pg_ctl`. Для отдельного тестового сервера роль в `TEST_DATABASE_URL` должна иметь `CREATEDB`. Тесты создают и удаляют собственные базы `midori_test_*`.

Профиль `checks` запускает проверки в Linux-контейнере.

```powershell
docker compose --profile checks build checks
docker compose --profile checks run --rm checks
```

### Сквозная проверка frontend и API

Установите зависимости frontend через `npm ci` и выполните команду из `backend`.

```powershell
..\.venv\Scripts\python.exe -m scripts.integration_review --postgres-bin D:/PGdb/bin --check
```

Команда запускает FastAPI, Vite и временный PostgreSQL, проверяет клиент с настоящим API и останавливает сервисы. Тестовые письма сохраняются внутри временного стенда. Порт Vite можно изменить через `--frontend-port`. Для ручной проверки передайте `--stop-file` вместо `--check`. Непустой набор тестовых данных создаётся внутри стенда.

## Обновление зависимостей

Из `backend` используйте `pip-tools` с Python целевой платформы. Команды ниже обновляют файлы для Windows.

```powershell
../.venv/Scripts/python.exe -m piptools compile --output-file requirements.lock pyproject.toml
../.venv/Scripts/python.exe -m piptools compile --extra dev --constraint requirements.lock --output-file requirements-dev.lock pyproject.toml
../.venv/Scripts/python.exe -m pip install --require-hashes -r requirements-dev.lock
../.venv/Scripts/python.exe -m pip check
```

Для Linux используйте соответствующие `*-linux.lock` и ограничения версий из Windows-файлов. После изменения зависимостей выполните проверки целевой платформы.
