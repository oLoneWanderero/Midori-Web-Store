# Приёмка backend рейтинга и каталога

BE-13.6, 13 ноября 2026 года. Проверяется реализованный BE-13 по
[контракту рейтинга](product-ratings-api.md), [каталогу](catalog-api.md)
и [единому плану](epics.md#be-13). Отзывы ранее приняты в
[BE-12.7](reviews-acceptance.md), их интерфейс — в [FE-12.7](reviews-frontend-acceptance.md).

## Границы приёмки

Принимаются серверные среднее и количество оценок в каталоге и деталях,
минимальный рейтинг, обе сортировки, согласованность показателей и выдачи
после действий автора, модератора и аккаунта. Проверки используют настоящий
временный PostgreSQL и HTTP-клиенты FastAPI. База магазина, его `.env`
и реальная почта не используются.

В JSON `rating_average` — число с округлением ROUND_HALF_UP до одного знака
либо null, `rating_count` — безопасное неотрицательное целое. Без оценок
допустима только пара null/0. Оценки без текста учитываются; скрытые отзывы
и удалённые авторы исключаются. Блокировка и смена роли сохраняют прежние оценки.

Порог от 1 до 5 с максимум одним десятичным знаком сравнивается с исходным AVG,
как и сортировки. Все условия применяются до `total` и пагинации.
При равенстве действует `id ASC`; товары без оценок идут в конец обеих сортировок
и не проходят заданный минимум. Список и детали используют одну семантику расчёта.

Новых зависимостей, миграций и производственного кода в BE-13.6 нет:
актуальная миграция — `0012_product_reviews`. Текущий frontend совместим
с ответами, но отображение рейтинга, выбор условий, URL и обновление связанных
данных относятся к FE-13. Интерфейс нового рейтинга этой приёмкой не закрывается.

## Требования и подтверждение

| Область | Подтверждённое поведение | Проверки |
| --- | --- | --- |
| Формат | Обязательные ключи, JSON-числа, диапазон 1–5, точность, согласованная пара null/0; ошибки не подменяются фиктивным нулём | `test_rating_response_serializes_a_valid_pair_as_numbers`, `test_rating_response_rejects_missing_invalid_or_inconsistent_values` в [контракте](../backend/tests/test_products_contract.py); [ошибочные агрегаты](../backend/tests/test_product_rating_responses.py) |
| Состав оценок | Все оценки 1–5, необязательный текст, разные роли с одинаковым весом, исключение скрытого и удалённого автора, число больше страницы отзывов | `test_postgresql_averages_all_scores_including_reviews_without_text`, `test_tombstoned_author_is_excluded_even_if_an_old_review_remains` в [расчёте](../backend/tests/test_product_ratings.py) |
| Округление и точный порог | Половина округляется вверх; 4.25 и 13/3 показываются как 4.3, но фильтруются и сортируются по исходным значениям; 4.45 не проходит минимум 4.5 | `test_display_rounding_uses_decimal_half_up` в [расчёте](../backend/tests/test_product_ratings.py), `test_threshold_and_both_sorts_use_raw_averages_even_when_display_values_are_equal` в [отборе](../backend/tests/test_product_rating_filters.py) |
| Публикация и команды | Публикация без текста, изменение оценки и только текста, скрытие, правка скрытого, восстановление, удаление и последняя оценка изменяют рейтинг, место и соответствие минимуму; 409/422 не перезаписывают его | `test_author_and_moderator_commands_move_products_between_rating_results` в [итоговых сценариях](../backend/tests/test_rating_acceptance.py) |
| Аккаунт | Блокировка/разблокировка и роль не меняют прежние показатели; неуспешное удаление сохраняет их; успешное удаляет все свои оценки, включая скрытые, и сохраняет чужие | `test_account_actions_update_all_product_ratings_and_remove_hidden_authored_scores` в [итоговых сценариях](../backend/tests/test_rating_acceptance.py); [жизненный цикл отзывов](../backend/tests/test_review_lifecycle.py) |
| Видимость | Архив и черновик не возвращают публичные детали и не попадают в выдачу; личная правка в архиве сохраняется; после публикации рейтинг актуален, скрытие сохраняется | `test_archived_product_returns_with_its_current_rating_after_republication` в [итоговых сценариях](../backend/tests/test_rating_acceptance.py); [правила каталога](../backend/tests/test_products.py) |
| Ввод и Swagger | Минимум принимает 1–5 с максимум одним знаком; пустое, пробелы, лишняя точность, знак, запятая, экспонента и нечисловое значение безопасно отклоняются; старые сортировки и значение по умолчанию сохранены | `test_invalid_product_queries_return_safe_422`, `test_minimum_rating_accepts_bounded_decimal_strings_without_float_conversion` и проверки Swagger в [контракте](../backend/tests/test_products_contract.py) |
| Сочетания и страницы | Рейтинг объединяется с поиском, веткой категории, брендом, страной, ценой и наличием до подсчёта; границы, пустая страница и очень большой номер сохраняют правильный total | `test_rating_combines_with_search_category_branch_brand_country_price_stock_and_visibility`, `test_rating_filter_runs_before_total_and_pagination_and_preserves_empty_pages` в [отборе](../backend/tests/test_product_rating_filters.py) |
| Равенство и отсутствие оценок | Различия имён, дат и количества оценок не заменяют ID при равном исходном среднем; повторные страницы не содержат пропусков/повторов на неизменных данных | `test_equal_raw_ratings_and_unrated_tail_keep_id_order_across_page_boundaries` в [отборе](../backend/tests/test_product_rating_filters.py) |
| Один снимок и число запросов | На страницу и детали выполняется один SELECT; изображения не умножают оценки; конкурентная запись не смешивает старые items с новым total/рейтингом | `test_paginated_products_and_detail_each_use_one_query_regardless_of_item_count`, `test_product_and_rating_fields_share_one_snapshot_during_a_concurrent_publication` в [ответах](../backend/tests/test_product_rating_responses.py); `test_filtered_total_page_and_ratings_share_a_snapshot_during_a_concurrent_score_change` в [отборе](../backend/tests/test_product_rating_filters.py) |
| Откат и потеря ответа | Сбой до commit откатывает оценку и сохраняет выдачу; после потерянного ответа уже выполненный commit виден чтением без повторной записи; старая версия получает 409 | `test_failed_review_transaction_preserves_rating_and_filter_results`, `test_committed_rating_is_readable_after_a_lost_reply_without_repeating_the_write` в [итоговых сценариях](../backend/tests/test_rating_acceptance.py) |
| Индексы и планы | Действует область расчёта деталей по ID/slug, используются существующие индексы; проверены 18 планов на 10 000 товаров и 58 800 отзывов | [SQL-планы BE-13.5](rating-query-plans.md), [область расчёта](../backend/tests/test_product_ratings.py), [состав и защита стенда](../backend/tests/test_catalog_plans.py), [метаданные индексов](../backend/tests/test_product_review_models.py) |

## Результаты проверок

Добавлены шесть сквозных HTTP-проверок в `test_rating_acceptance.py`.
Они проверяют список, детали по ID и прежнему текстовому адресу, публичное
количество отзывов и отбор после каждого изменения. Отдельный прогон — **6/6**;
форматирование, Ruff и строгий mypy всего backend проходят.

Полный backend-прогон — **1861/1861** за 1309,98 секунды (21 минута 50 секунд).
После уточнения фикстуры прежнего текстового адреса все шесть итоговых сценариев
повторно прошли за 9,78 секунды; производственный код не менялся. В этом сценарии
текстовый адрес действительно отличается от числового ID.

Все **15/15** сценариев текущего frontend с настоящим API на отдельной временной
PostgreSQL прошли. Они подтверждают совместимость существующих экранов и клиента,
а не реализацию интерфейса FE-13.

Состав данных, условия и времена SQL-планов остаются результатом BE-13.5:
производственные запросы в BE-13.6 не менялись. Это локальные замеры SQL,
которые не обещают время HTTP-ответа или поведение под конкурентной нагрузкой.

BE-13 принят полностью; одновременно закрыта серверная задача CONTENT-01.5,
объединяющая результаты BE-12 и BE-13. На момент приёмки следующей задачей была
FE-13.1: ручные модели и проверка новых полей ответов. Её результат описан
в [контракте клиента](product-ratings-api.md#клиент-fe-131).
CONTENT-01.6 и CONTENT-01.7 остаются открытыми.

## Воспроизведение

Из корня репозитория с установленными зависимостями `.venv` и PostgreSQL:

```powershell
$previousRatingOptions = $env:PYTEST_ADDOPTS
$env:PYTEST_ADDOPTS = '-p no:cacheprovider'
try {
    & ./.venv/Scripts/python.exe backend/scripts/check_postgres.py --postgres-bin D:/PGdb/bin
    $ratingCheckExit = $LASTEXITCODE
} finally {
    if ($null -eq $previousRatingOptions) {
        Remove-Item Env:PYTEST_ADDOPTS
    } else {
        $env:PYTEST_ADDOPTS = $previousRatingOptions
    }
}
if ($ratingCheckExit -ne 0) { throw "Backend checks failed: $ratingCheckExit" }
```

`--postgres-bin` задаёт свой каталог PostgreSQL binaries. Runner создаёт
отдельный кластер и тестовые базы, запускает форматирование, Ruff, mypy и pytest,
затем останавливает сервер и очищает временные данные. Для короткого прогона
итоговых сценариев значение `PYTEST_ADDOPTS` заменяется на
`tests/test_rating_acceptance.py -p no:cacheprovider`.

Совместимость frontend проверяется из каталога `backend`:

```powershell
& ../.venv/Scripts/python.exe -m scripts.integration_review --postgres-bin D:/PGdb/bin --frontend-port 5184 --check
```

Этот стенд использует собственные PostgreSQL, FastAPI, Vite и тестовую почту,
не требует работающего магазина. Порт frontend должен быть свободен.

## Практические границы

- Один снимок гарантируется внутри ответа; разные GET могут увидеть разные
  состояния, если между ними произошёл commit.
- После неизвестного результата записи нужно перечитать состояние: 500 после
  commit не означает, что изменение не было сохранено.
- На момент BE-13.6 интерфейс FE-13 и совместная приёмка CONTENT-01.7 оставались
  отдельными задачами. FE-13 затем прошёл [приёмку интерфейса](ratings-frontend-acceptance.md)
  с настоящим API, клавиатурой и узким окном; CONTENT-01.6 закрыта.
  Совместная приёмка CONTENT-01.7 остаётся открытой.
