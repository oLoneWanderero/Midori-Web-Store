# Структура репозитория

Создан каркас каталогов согласно базовой архитектуре. Пустые каталоги содержат `.gitkeep`, чтобы структура сохранялась при клонировании.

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
│   ├── src/
│   │   ├── app/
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
│   └── repository-structure.md
├── .env.example
├── .gitignore
└── README.md
```

`.env.example` содержит предлагаемые настройки без секретов. Приложение пока их не читает; окончательный формат проверяется при реализации настроек.

`main.py`, `package.json`, lock-файлы, Dockerfile и Compose-конфигурации добавляются на этапе рабочего основания вместе с запускаемым приложением. Пустые файлы с этими именами не создаются: они выглядели бы как готовая конфигурация, но не обеспечивали бы запуск.

Детальные `database.md`, `api.md` и `business-rules.md` добавляются при проектировании соответствующих функциональных срезов.
