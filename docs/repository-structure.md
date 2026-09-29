# Структура репозитория

Структура соответствует базовой архитектуре. Пустые каталоги содержат `.gitkeep`, чтобы сохраняться при клонировании. Frontend содержит рабочее приложение; backend и Nginx пока представлены каркасом каталогов.

```text
Midori-Web-Store/
├── backend/
│   ├── app/
│   │   ├── api/v1/
│   │   │   ├── staff/
│   │   │   └── admin/
│   │   ├── models/
│   │   ├── schemas/
│   │   ├── services/
│   │   ├── core/
│   │   ├── db/
│   │   └── management/
│   ├── alembic/versions/
│   ├── tests/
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
└── README.md
```

Корневой `.env.example` содержит предлагаемые настройки backend без секретов. Настройки frontend находятся в `frontend/.env.example` и описаны в [frontend README](../frontend/README.md).

Точка входа React, зависимости, lock-файл, конфигурации сборки и проверок реализованы. Backend `main.py`, Dockerfile и Compose-конфигурации добавляются вместе с соответствующим рабочим окружением.

Детальные `database.md`, `api.md` и `business-rules.md` добавляются при проектировании соответствующих функциональных срезов.
