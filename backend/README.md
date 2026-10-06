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

Lock-файлы подготовлены и проверены для Python 3.14.6 на Windows x64.
Перед добавлением Linux-контейнера зависимости нужно разрешить и проверить
в целевом окружении: набор платформенных зависимостей может отличаться.

## Запуск API

Из корня репозитория:

```powershell
Set-Location backend
../.venv/Scripts/python.exe -m app
```

Сервер доступен по `http://127.0.0.1:8000`. В development и test документация
находится на `/docs`, схема — на `/openapi.json`. В production оба адреса отключены.
Остановка — `Ctrl+C`. PostgreSQL для текущего запуска не требуется.
Бизнес-маршруты еще не добавлены: `/` возвращает 404, OpenAPI пока содержит пустой `paths`.

### Настройки окружения

Значения по умолчанию позволяют запустить сервер без `.env`. Для локальных настроек
можно скопировать корневой `.env.example` в `.env`, если этот файл еще не создан.
Путь к `.env` определяется относительно репозитория и не зависит от рабочего каталога.
Переменные процесса имеют приоритет над `.env`; после изменения нужен перезапуск.
`.env` исключен из Git. Пароли и токены не записывают в исходный код или шаблон.

| Переменная | По умолчанию | Допустимые значения |
| --- | --- | --- |
| `ENVIRONMENT` | `development` | `development`, `test`, `production` |
| `APP_HOST` | `127.0.0.1` | IPv4 или IPv6 адрес для привязки сервера |
| `APP_PORT` | `8000` | Целое число от 1 до 65535 |
| `LOG_LEVEL` | `INFO` | `DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL` |

Пример переопределения порта в PowerShell перед запуском:

```powershell
$env:APP_PORT = "8001"
../.venv/Scripts/python.exe -m app
```

Неверные настройки останавливают запуск. Сообщение содержит названия проблемных полей
без их значений. Настройки БД, сессий и остальных функций в `.env.example` пока
зарезервированы; приложение их не читает.

### Логи

Команда `python -m app` настраивает JSON-логи в stdout. Каждая строка содержит время
UTC, уровень и событие. Запросы дополнительно содержат метод, шаблон маршрута,
HTTP-статус и длительность в миллисекундах. Для неизвестного маршрута `route` равен `null`.
События запуска и остановки содержат название окружения.

```json
{"timestamp":"2026-10-06T05:00:00+00:00","level":"INFO","event":"request_completed","method":"GET","route":"/docs","status":200,"duration_ms":1.25}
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

Она проверяет версию Python, форматирование Ruff, правила Ruff, строгие типы mypy
и запускает pytest. Mypy проверяет приложение, команды разработки и тесты.
Отсутствие тестов и ошибки проверок завершают команду с ненулевым кодом.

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

## Структура

| Каталог | Назначение |
| --- | --- |
| `app/main.py` | Фабрика FastAPI и жизненный цикл приложения |
| `app/__main__.py` | Запуск Uvicorn с настройками и JSON-логами |
| `app/api/v1/` | Публичные и пользовательские маршруты REST API |
| `app/api/v1/staff/` | Маршруты для сотрудников |
| `app/api/v1/admin/` | Маршруты администратора |
| `app/models/` | Модели SQLAlchemy |
| `app/schemas/` | Схемы запросов и ответов Pydantic |
| `app/services/` | Бизнес-операции и границы транзакций |
| `app/core/` | Настройки, безопасность, ошибки и логирование |
| `app/db/` | Подключение к PostgreSQL и сессии |
| `app/management/` | Создание администратора, истечение резервов, очистка |
| `alembic/versions/` | Миграции БД |
| `tests/` | Проверки реализованных функций |
| `scripts/` | Локальные команды разработки |

## Статус

Реализованы приложение FastAPI, настройки development/test/production, JSON-логи
и тесты запуска, конфигурации и защиты логов от утечек. Подключение PostgreSQL
и миграции — следующий этап BE-01.3.

См. [архитектуру](../docs/architecture.md) и [план](../docs/roadmap.md).
