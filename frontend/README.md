# Frontend

Клиентская часть магазина на React, TypeScript и Vite: витрина, личный кабинет и рабочие панели сотрудников.

| Каталог | Назначение |
| --- | --- |
| `src/app/router/` | Маршрутизация приложения |
| `src/app/providers/` | Общие провайдеры приложения |
| `src/pages/` | Страницы витрины, личного кабинета и рабочих панелей |
| `src/features/` | Пользовательские функции: auth, catalog, search, cart, checkout, orders, staff, admin |
| `src/entities/` | Общие представления product, category, user и order |
| `src/shared/api/` | API client и типы, генерируемые из OpenAPI |
| `src/shared/ui/` | Общие элементы интерфейса |
| `src/shared/hooks/` | Общие React hooks |
| `src/shared/lib/` | Общие вспомогательные функции |
| `src/shared/types/` | Общие типы, не дублирующие контракт API |

Тесты компонентов размещаются рядом с реализацией.

## Статус

Реализация приложения и конфигурация сборки отсутствуют. Репозиторий содержит структуру каталогов.

См. [архитектуру](../docs/architecture.md) и [план](../docs/roadmap.md).
