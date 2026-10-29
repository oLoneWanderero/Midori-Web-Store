# Структура репозитория

Структура соответствует базовой архитектуре. Пустые каталоги содержат `.gitkeep`, чтобы сохраняться при клонировании. Frontend содержит рабочее приложение; в backend реализованы приложение FastAPI, конфигурация, логи и проверки, Nginx пока представлен каркасом каталогов.

```text
Midori-Web-Store/
├── backend/
│   ├── app/
│   │   ├── __init__.py
│   │   ├── __main__.py
│   │   ├── main.py
│   │   ├── api/
│   │   │   ├── __init__.py
│   │   │   └── v1/
│   │   │       ├── __init__.py
│   │   │       ├── health.py
│   │   │       ├── auth.py
│   │   │       ├── staff/
│   │   │       └── admin/
│   │   ├── models/
│   │   │   ├── __init__.py
│   │   │   └── user.py
│   │   ├── schemas/
│   │   │   ├── __init__.py
│   │   │   ├── health.py
│   │   │   ├── errors.py
│   │   │   └── auth.py
│   │   ├── services/
│   │   │   ├── __init__.py
│   │   │   └── auth.py
│   │   ├── core/
│   │   │   ├── __init__.py
│   │   │   ├── config.py
│   │   │   ├── csrf.py
│   │   │   ├── csrf_middleware.py
│   │   │   ├── errors.py
│   │   │   ├── http.py
│   │   │   ├── logging.py
│   │   │   ├── passwords.py
│   │   │   ├── request_context.py
│   │   │   ├── request_logging.py
│   │   │   └── session_tokens.py
│   │   ├── db/
│   │   │   ├── __init__.py
│   │   │   ├── base.py
│   │   │   └── session.py
│   │   └── management/
│   │       ├── __init__.py
│   │       ├── container.py
│   │       ├── bootstrap_admin.py
│   │       └── migrate.py
│   ├── alembic/
│   │   ├── env.py
│   │   ├── script.py.mako
│   │   └── versions/
│   │       ├── 0001_baseline.py
│   │       └── 0002_users_sessions.py
│   ├── alembic.ini
│   ├── tests/
│   ├── scripts/
│   │   ├── check.py
│   │   └── check_postgres.py
│   ├── .python-version
│   ├── pyproject.toml
│   ├── requirements.lock
│   ├── requirements-dev.lock
│   ├── requirements-linux.lock
│   ├── requirements-dev-linux.lock
│   └── README.md
├── frontend/
│   ├── .env.example
│   ├── .node-version
│   ├── .npmrc
│   ├── index.html
│   ├── package.json
│   ├── package-lock.json
│   ├── tsconfig.json
│   ├── tsconfig.app.json
│   ├── tsconfig.node.json
│   ├── vite.config.ts
│   ├── eslint.config.js
│   ├── src/
│   │   ├── main.tsx
│   │   ├── vite-env.d.ts
│   │   ├── test/
│   │   ├── app/
│   │   │   ├── styles.css
│   │   │   ├── router/
│   │   │   └── providers/
│   │   ├── pages/
│   │   ├── features/
│   │   │   ├── auth/
│   │   │   ├── catalog/
│   │   │   ├── search/
│   │   │   ├── cart/
│   │   │   ├── checkout/
│   │   │   ├── orders/
│   │   │   ├── staff/
│   │   │   └── admin/
│   │   ├── entities/
│   │   │   ├── product/
│   │   │   ├── category/
│   │   │   ├── user/
│   │   │   └── order/
│   │   └── shared/
│   │       ├── api/
│   │       ├── ui/
│   │       ├── hooks/
│   │       ├── lib/
│   │       └── types/
│   ├── Dockerfile
│   ├── .dockerignore
│   └── README.md
├── nginx/
│   └── README.md
├── docs/
│   ├── architecture.md
│   ├── roadmap.md
│   ├── frontend-epics.md
│   ├── backend-epics.md
│   └── repository-structure.md
├── .env.example
├── .gitignore
├── compose.yaml
└── README.md
```

Корневой `.env.example` содержит настройки backend без секретов. Настройки приложения и `DATABASE_URL` уже используются; параметры следующих функций пока зарезервированы. Подключение PostgreSQL и миграции описаны в [backend README](../backend/README.md). Настройки frontend находятся в `frontend/.env.example` и описаны в [frontend README](../frontend/README.md).

Точки входа React и FastAPI, зависимости, lock-файлы, конфигурации проверок,
Dockerfile обеих частей и Compose реализованы. `docker compose up --build`
запускает базу, миграции, инициализацию администратора, backend, worker и frontend.
Остановка сохраняет данные БД и uploads в именованных томах.

Детальные `database.md`, `api.md` и `business-rules.md` добавляются при проектировании соответствующих функциональных срезов.
