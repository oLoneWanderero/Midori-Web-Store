# Приемка backend оценок и отзывов

BE-12.7, 12 ноября 2026 года. Проверяется реализованный BE-12 по
[контракту отзывов](reviews-api.md) и [единому плану](epics.md#be-12).
Проверки используют настоящий временный PostgreSQL, HTTP-клиенты FastAPI
и сохраненное состояние БД. База магазина и учетные данные `.env` не используются.

## Границы результата

Принимаются девять маршрутов: публичный, личный и два административных GET,
создание, правка, удаление, скрытие и восстановление. Оценки, тексты, версии,
модерация и интеграция с аккаунтом/каталогом реализованы. Товар без остатка
доступен для отзыва; покупка не требуется. Новых зависимостей и миграций в BE-12.7
нет: актуальная ревизия БД — `0012_product_reviews`.

На момент приемки backend интерфейс и ручной клиент отзывов еще не были реализованы.
Клиент, модели, парсеры и настройки Query добавлены и проверены позднее в FE-12.1;
раздел добавлен в FE-12.2, локальная форма и предпросмотр — в FE-12.3.
FE-12.4 добавил собственный отзыв и экран модерации с рабочими командами ADMIN.
FE-12.5 подключил публикацию, правки и удаление с подтверждением через форму автора.
FE-12.6 добавил обработку жизненного цикла сессии/видимости.
Общая [приемка интерфейса](reviews-frontend-acceptance.md) завершена в FE-12.7.
Средняя оценка, число оценок,
сортировка и фильтрация каталога относятся к BE-13/FE-13. Наличие API не означает
приемку этих функций или проверки на физическом телефоне.

## Требования и подтверждение

В таблице названы основные проверки; связанные параметризованные случаи
находятся в тех же файлах. Имена функций позволяют найти конкретный сценарий.

| Область | Подтвержденный результат | Проверки |
| --- | --- | --- |
| Полный HTTP-сценарий | Все оценки 1–5, публикация без текста, правка, скрытие, отказ STAFF, конфликт версии, правка скрытого, восстановление, удаление и новая публикация с другим ID | `test_complete_http_workflow_preserves_versions_visibility_and_plain_text` в [итоговых сценариях](../backend/tests/test_review_acceptance.py) |
| Сессия и CSRF | Гость читает публичный список; отсутствующая, истекшая, заблокированная и удаленная сессия не выполняют личные команды; недоверенные Origin и CSRF отклоняются без записи | `test_publication_requires_a_current_active_session`, `test_publication_rejects_invalid_csrf_without_writing` в [публикации](../backend/tests/test_review_publication.py); `test_all_commands_require_a_current_active_session`, `test_all_commands_reject_untrusted_requests` в [командах](../backend/tests/test_review_changes.py) |
| Владение и роли | CUSTOMER, STAFF и ADMIN публикуют без покупки; чужие личные PUT/DELETE дают 404 независимо от роли; только текущий ADMIN модерирует | `test_any_role_can_publish_without_stock_or_purchase` в [публикации](../backend/tests/test_review_publication.py); `test_foreign_review_is_not_available_even_to_staff_or_admin`, `test_only_admin_can_moderate` в [командах](../backend/tests/test_review_changes.py) |
| Строгий ввод | Только целая JSON-оценка 1–5; строки, bool, дроби, null, неизвестные поля и некорректные ID/версии отклоняются; DELETE принимает версию в query без тела | [контракт и схемы](../backend/tests/test_product_reviews_contract.py); `test_invalid_json_input_is_a_safe_validation_error` в [публикации](../backend/tests/test_review_publication.py); `test_delete_requires_only_a_valid_version_query_and_no_body`, `test_body_fields_and_query_parameters_are_an_allowlist` в [командах](../backend/tests/test_review_changes.py) |
| Текст и Unicode | Пустой комментарий становится null; CRLF/CR нормализуются; длина считается в кодовых точках; 2000/2001 для комментария и 500/501 для причины проверены через HTTP и длину в PostgreSQL; NUL и непарные суррогаты отклоняются | [контракт](../backend/tests/test_product_reviews_contract.py), `test_normalized_unicode_limits_hold_in_http_commands_and_postgresql` в [итоговых сценариях](../backend/tests/test_review_acceptance.py) |
| Повторная публикация | Уникальность автор/товар включает скрытые отзывы; повтор POST не редактирует существующую запись; после удаления можно создать новую | `test_repeat_conflicts_without_changing_the_existing_review`, `test_database_unique_violation_maps_to_the_same_safe_conflict` в [публикации](../backend/tests/test_review_publication.py); `test_delete_is_final_and_old_retries_cannot_delete_a_new_review` в [командах](../backend/tests/test_review_changes.py) |
| Версии и модерация | Устаревшая версия проверяется до сравнения содержимого; неизменная команда не меняет версию/даты; правка автора сохраняет скрытие; восстановление очищает все поля скрытия; предел безопасного целого не переполняется | `test_unchanged_update_preserves_version_and_dates_but_stale_version_still_conflicts`, `test_moderation_and_author_edit_preserve_each_others_fields`, `test_safe_integer_version_limit_does_not_wrap_or_break_deletion` в [командах](../backend/tests/test_review_changes.py) |
| Публичность и выдача | Скрытые отзывы исключаются до пагинации; total и items согласованы; порядок стабилен при одинаковых датах; свой отзыв читается отдельно от публичной страницы; нет N+1 и контактов автора в SQL/DTO | `test_each_read_uses_one_data_query_without_n_plus_one_or_commits`, `test_public_visibility_items_and_total_share_one_snapshot`, `test_any_logged_in_role_reads_only_its_own_review_independent_of_public_page` в [чтении](../backend/tests/test_product_reviews.py) |
| Каталог и склад | Нулевой остаток разрешен; публичность совпадает с каталогом; архивирование бренда/ветки/товара сохраняет отзывы; восстановление товара требует отдельной публикации; прежние ограничения удаления по складу и истории действуют | [чтение](../backend/tests/test_product_reviews.py); `test_archive_restore_and_republication_preserve_moderation`, `test_archived_references_keep_reviews_until_the_product_is_public_again`, `test_reviews_do_not_bypass_product_deletion_guards` в [жизненном цикле](../backend/tests/test_review_lifecycle.py) |
| Удаление аккаунта | Все собственные отзывы удаляются с обезличиванием одной транзакцией; чужие отзывы и решения прежнего модератора остаются; повторная регистрация не наследует данные | `test_account_deletion_removes_all_authored_reviews_atomically`, `test_deleting_moderator_keeps_foreign_hiding_decisions` в [жизненном цикле](../backend/tests/test_review_lifecycle.py); [удаление аккаунта](../backend/tests/test_account_deletion.py) |
| Блокировка и смена роли | Блокировка отзывает сессии, сохраняя прежние отзывы; разблокировка требует нового входа; смена роли меняет права, не содержимое отзывов | `test_block_and_unblock_keep_reviews_and_require_a_new_login`, `test_current_role_controls_moderation_without_changing_existing_reviews` в [жизненном цикле](../backend/tests/test_review_lifecycle.py) |
| Параллельные команды | Два POST не обходят уникальность; правки автора/ADMIN не затирают друг друга; редактирование/удаление и два модератора сериализуются; сессия/роль перечитываются после ожидания | `test_parallel_http_publications_are_atomic` в [публикации](../backend/tests/test_review_publication.py); [конкурентные команды](../backend/tests/test_review_change_races.py) |
| Публикация одновременно с удалением | Старый DELETE не удаляет новую запись: POST получает 409 до удаления либо создает замену после него; итоговое число строк соответствует ответам | `test_parallel_http_publication_and_deletion_cannot_remove_the_replacement` в [итоговых сценариях](../backend/tests/test_review_acceptance.py) |
| Конкурентный жизненный цикл | Удаление аккаунта одновременно с публикацией, правкой, удалением, модерацией и удалением товара не оставляет собственных отзывов и не восстанавливает удаленные; порядок блокировок согласован | [гонки жизненного цикла](../backend/tests/test_review_lifecycle_races.py); `test_product_deletion_and_review_change_follow_the_same_lock_order` в [конкурентных командах](../backend/tests/test_review_change_races.py) |
| Сбой и потерянный ответ | Ошибки flush, построения ответа и commit откатывают изменения; сбой очистки аккаунта откатывает отзывы и обезличивание; после потерянного ответа состояние выясняется чтением без повторного POST | `test_publication_failure_rolls_back_without_claiming_success`, `test_lost_response_is_recovered_by_own_read_without_republishing` в [публикации](../backend/tests/test_review_publication.py); `test_failures_roll_back_the_entire_command`, `test_lost_response_is_resolved_by_reading_state_before_retry` в [командах](../backend/tests/test_review_changes.py); `test_any_failure_rolls_back_review_cleanup_even_for_direct_service_callers` в [жизненном цикле](../backend/tests/test_review_lifecycle.py) |
| БД и миграция | CHECK, уникальность, внешние ключи, каскады и состояние скрытия проверены прямыми SQL-записями; upgrade/downgrade/reupgrade сохраняют прежние данные | [ограничения модели](../backend/tests/test_product_review_models.py) и [миграция](../backend/tests/test_product_review_migration.py) |
| Swagger и клиент | Раздельные публичные/личные/admin DTO; девять операций, коды ответов и строгие схемы; примеры четырех тел проходят реальную валидацию | [контрактные тесты](../backend/tests/test_product_reviews_contract.py) и [схемы](../backend/app/schemas/product_review.py); [контракт ручного клиента](reviews-api.md#контракт-ручного-клиента-fe-121) |

Проверка HTML/Markdown-подобного текста здесь подтверждает сохранение обычной строки
и отсутствие лишних полей в ответах. Безопасный вывод текстовыми узлами React,
сохранение формы при конфликте, клавиатура и узкое окно проверены в FE-12.
Проверка на физическом мобильном устройстве пока не проводилась.

## Результаты и воспроизведение

Форматирование, Ruff и строгий mypy проходят. Отдельный прогон новых итоговых
HTTP-сценариев и контрактных тестов: **96/96**, 9,74 секунды.
Полный backend-прогон на отдельном PostgreSQL 18.6: **1747/1747**,
1141,23 секунды (19 минут 1 секунда). Проверены 252 внутренние ссылки и якоря;
в матрице найдены все 36 указанных имен тестов. На момент BE-12.7 в плане сохранены 131 идентификатор
задачи; изменена только отметка BE-12.7: 109 выполнены, 22 открыты.

Из корня репозитория, с установленными зависимостями `.venv` и PostgreSQL binaries:

```powershell
$env:PYTEST_ADDOPTS = '-p no:cacheprovider'
try {
    & ./.venv/Scripts/python.exe backend/scripts/check_postgres.py --postgres-bin D:/PGdb/bin
    $reviewCheckExit = $LASTEXITCODE
} finally {
    Remove-Item Env:PYTEST_ADDOPTS
}
if ($reviewCheckExit -ne 0) { throw "Backend checks failed: $reviewCheckExit" }
```

`--postgres-bin` указывает на локальный каталог PostgreSQL. Runner создает отдельный
временный кластер и тестовые базы, затем останавливает и очищает их; форматирование,
Ruff и mypy входят в ту же проверку. Для короткого прогона вместо значения
PYTEST_ADDOPTS выше используется
`tests/test_review_acceptance.py tests/test_product_reviews_contract.py -p no:cacheprovider`.

Все ранее закрытые задачи сохраняют свои номера и результаты. На момент приемки
backend следующей задачей была FE-12.1; клиент и публичный раздел уже выполнены,
форма с предпросмотром, собственный отзыв, команды автора, модерация и жизненный
цикл сессии/видимости также выполнены; итоговая приёмка FE-12.7 завершена.
Во frontend прошли 538 тестов в 61 файле, 15 сценариев с настоящим API,
проверка клавиатуры и окна браузера шириной 360 px. Физический телефон не проверялся.
Backend рейтинга прошёл [приёмку BE-13.6](ratings-acceptance.md), CONTENT-01.5 закрыта.
CONTENT-01.6 закрыта по результатам FE-12/13. FE-13.1 добавил модели и парсеры рейтинга;
FE-13.2 добавил представление рейтинга, FE-13.3 — выбор минимума и сортировки.
FE-13.4 завершил проверку URL, навигации и кеша. FE-13.5 подключил обновление
рейтинга и выдач после команд отзывов; 699 тестов frontend и 20 сценариев
с настоящим API прошли. FE-13.6 завершил [приёмку интерфейса рейтинга](ratings-frontend-acceptance.md):
706 тестов frontend и 21 сценарий с настоящим API прошли.
FE-13 завершён; следующая задача — CONTENT-01.7.
