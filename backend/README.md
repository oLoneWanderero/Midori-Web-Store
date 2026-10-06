# Backend

Серверная часть магазина на FastAPI: REST API, бизнес-логика и работа с PostgreSQL.

## Окружение

Используется Python **3.14.6**, закрепленный в `.python-version` и `pyproject.toml`.
Виртуальное окружение `.venv` находится в корне репозитория и не хранится в Git.

Рабочие зависимости: FastAPI, Pydantic Settings, SQLAlchemy 2, psycopg 3,
Alembic и Uvicorn. Инструменты разработки: pytest, HTTPX, Ruff, mypy и pip-tools.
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

## Локальные проверки

Общая команда из корня репозитория:

```powershell
.\.venv\Scripts\python.exe backend/scripts/check.py
```

Она проверяет версию Python, форматирование Ruff, правила Ruff, строгие типы mypy
и запускает pytest. Отсутствие тестов допускается только до создания `app/main.py`
и явно отмечается в выводе.
Ошибки собранных тестов всегда завершают проверку с ненулевым кодом.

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

Python-проект, зависимости и инструменты проверок настроены. Приложение FastAPI,
подключение к БД, миграции и тесты серверных функций добавляются следующими этапами.
Команда запуска API появится вместе с приложением.

См. [архитектуру](../docs/architecture.md) и [план](../docs/roadmap.md).
