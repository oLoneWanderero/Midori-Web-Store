"""Author ownership, version conflicts, moderation and failure recovery through HTTP."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from review_test_helpers import ReviewContext, assert_error, assert_private
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import (
    Brand,
    Product,
    ProductReview,
    ProductStatus,
    Sku,
    User,
    UserRole,
    UserSession,
)
from app.services import review_changes

pytestmark = pytest.mark.postgres

COMMANDS: dict[str, dict[str, object]] = {
    "update": {"rating": 2, "comment": "Новая оценка"},
    "delete": {},
    "hide": {"reason": "Причина скрытия"},
    "restore": {},
}


def prepare(ctx: ReviewContext, action: str) -> int:
    ctx.sign_in(ctx.admin if action in {"hide", "restore"} else ctx.author)
    if action == "restore":
        assert ctx.command("hide", reason="Причина скрытия").status_code == 200
        return 2
    return 1


@pytest.mark.parametrize("role", list(UserRole))
def test_author_of_any_role_can_edit_without_changing_identity_or_creation_time(
    review_context: ReviewContext, role: UserRole
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        session.get_one(User, ctx.author.user.id).role = role
    before, commerce = ctx.stored(), ctx.catalog.state()
    assert before is not None
    result = ctx.command("update", rating=5, comment="  Новый\r\nотзыв 🍵  ")
    assert result.status_code == 200, result.text
    assert_private(result)
    data = result.json()
    assert (data["rating"], data["comment"], data["version"]) == (5, "Новый\nотзыв 🍵", 2)
    after = ctx.stored()
    assert after is not None
    for key in (
        "id",
        "user_id",
        "product_id",
        "created_at",
        "is_hidden",
        "hidden_reason",
        "hidden_by",
        "hidden_at",
    ):
        assert after[key] == before[key]
    assert after["updated_at"] > before["updated_at"]
    assert "author_id" not in data and "hidden_by" not in data and "email" not in data
    assert ctx.public()["items"][0]["comment"] == "Новый\nотзыв 🍵"
    assert ctx.catalog.state() == commerce


def test_unchanged_update_preserves_version_and_dates_but_stale_version_still_conflicts(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    before = ctx.stored()
    same = ctx.command("update", rating=4, comment="  Первый отзыв\r\n")
    assert same.status_code == 200 and same.json()["version"] == 1
    assert ctx.stored() == before
    changed = ctx.command("update", rating=4)
    assert changed.status_code == 200 and changed.json()["comment"] is None
    before = ctx.stored()
    stale = ctx.command("update", rating=4)
    assert_error(stale, 409, "REVIEW_VERSION_CONFLICT")
    assert ctx.stored() == before


def test_moderation_and_author_edit_preserve_each_others_fields(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    original = ctx.stored()
    ctx.sign_in(ctx.admin)
    hidden = ctx.command("hide", reason="  Причина\r\nскрытия  ")
    assert hidden.status_code == 200, hidden.text
    assert_private(hidden)
    data = hidden.json()
    assert data["is_hidden"] and data["version"] == 2
    assert data["hidden_reason"] == "Причина\nскрытия"
    assert data["hidden_by"] == ctx.admin.user.id
    assert datetime.fromisoformat(data["hidden_at"]).utcoffset() == timedelta(0)
    assert data["hidden_at"] == data["updated_at"]
    assert ctx.public()["total"] == 0
    ctx.sign_in(ctx.author)
    own = ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews/me").json()["review"]
    assert own["is_hidden"] and own["hidden_reason"] == "Причина\nскрытия"
    assert "hidden_by" not in own
    edited = ctx.command("update", version=2, rating=1, comment="Правка автора")
    assert edited.status_code == 200 and edited.json()["version"] == 3
    stored = ctx.stored()
    assert stored is not None and original is not None
    assert stored["hidden_by"] == data["hidden_by"]
    assert stored["hidden_at"] == datetime.fromisoformat(data["hidden_at"])
    assert stored["hidden_reason"] == data["hidden_reason"]
    assert ctx.public()["total"] == 0
    ctx.sign_in(ctx.admin)
    assert_error(ctx.command("restore", version=2), 409, "REVIEW_VERSION_CONFLICT")
    restored = ctx.command("restore", version=3)
    assert restored.status_code == 200, restored.text
    data = restored.json()
    assert data["version"] == 4 and data["is_hidden"] is False
    assert all(data[key] is None for key in ("hidden_reason", "hidden_at", "hidden_by"))
    assert (data["rating"], data["comment"]) == (1, "Правка автора")
    assert ctx.public()["total"] == 1
    before = ctx.stored()
    assert ctx.command("restore", version=4).status_code == 200
    assert ctx.stored() == before
    assert_error(ctx.command("restore", version=3), 409, "REVIEW_VERSION_CONFLICT")
    assert ctx.stored() == before
    assert before is not None and before["created_at"] == original["created_at"]


def test_same_hiding_reason_is_a_noop_even_for_another_administrator(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    ctx.sign_in(ctx.admin)
    assert ctx.command("hide", reason="Причина скрытия").status_code == 200
    before = ctx.stored()
    with ctx.database.sessions.begin() as session:
        session.get_one(User, ctx.other.user.id).role = UserRole.ADMIN
    ctx.sign_in(ctx.other)
    assert ctx.command("hide", version=2, reason="  Причина скрытия  ").status_code == 200
    assert ctx.stored() == before
    assert_error(ctx.command("hide", reason="Причина скрытия"), 409, "REVIEW_VERSION_CONFLICT")
    result = ctx.command("hide", version=2, reason="Другая причина")
    assert result.status_code == 200 and result.json()["version"] == 3
    assert result.json()["hidden_by"] == ctx.other.user.id
    assert before is not None
    assert datetime.fromisoformat(result.json()["hidden_at"]) != before["hidden_at"]


@pytest.mark.parametrize("hidden", [False, True])
def test_delete_is_final_and_old_retries_cannot_delete_a_new_review(
    review_context: ReviewContext, hidden: bool
) -> None:
    ctx = review_context
    version = 1
    if hidden:
        ctx.sign_in(ctx.admin)
        assert ctx.command("hide", reason="Причина скрытия").status_code == 200
        version = 2
        ctx.sign_in(ctx.author)
    commerce = ctx.catalog.state()
    response = ctx.command("delete", version=version)
    assert response.status_code == 204, response.text
    assert response.content == b"" and "Content-Type" not in response.headers
    assert_private(response)
    assert ctx.stored() is None and ctx.public()["total"] == 0
    assert_error(ctx.command("delete", version=version), 404, "REVIEW_NOT_FOUND")
    created = ctx.catalog.client.post(
        f"/api/v1/products/{ctx.product_id}/reviews",
        json={"rating": 5},
        headers=ctx.catalog.headers,
    )
    assert created.status_code == 201, created.text
    assert created.json()["id"] != ctx.review_id and created.json()["version"] == 1
    assert_error(ctx.command("delete", version=version), 404, "REVIEW_NOT_FOUND")
    assert ctx.public()["items"][0]["id"] == created.json()["id"]
    assert ctx.catalog.state() == commerce


@pytest.mark.parametrize("action", ["update", "delete"])
@pytest.mark.parametrize("role", list(UserRole))
def test_foreign_review_is_not_available_even_to_staff_or_admin(
    review_context: ReviewContext, action: str, role: UserRole
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        session.get_one(User, ctx.other.user.id).role = role
    ctx.sign_in(ctx.other)
    before = ctx.stored()
    assert_error(ctx.command(action, version=1, **COMMANDS[action]), 404, "REVIEW_NOT_FOUND")
    assert ctx.stored() == before


@pytest.mark.parametrize("action", ["hide", "restore"])
@pytest.mark.parametrize("role", [UserRole.CUSTOMER, UserRole.STAFF])
def test_only_admin_can_moderate(
    review_context: ReviewContext, action: str, role: UserRole
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        session.get_one(User, ctx.author.user.id).role = role
    before = ctx.stored()
    assert_error(ctx.command(action, version=1, **COMMANDS[action]), 403, "FORBIDDEN")
    assert ctx.stored() == before


@pytest.mark.parametrize("action", list(COMMANDS))
def test_missing_review_and_stale_versions_are_safe(
    review_context: ReviewContext, action: str
) -> None:
    ctx = review_context
    version = prepare(ctx, action)
    before = ctx.stored()
    assert_error(
        ctx.command(action, version=version + 1, **COMMANDS[action]), 409, "REVIEW_VERSION_CONFLICT"
    )
    assert ctx.stored() == before
    ctx.review_id += 9999
    assert_error(ctx.command(action, version=1, **COMMANDS[action]), 404, "REVIEW_NOT_FOUND")


@pytest.mark.parametrize("case", ["guest", "blocked", "expired", "revoked", "deleted"])
def test_all_commands_require_a_current_active_session(
    review_context: ReviewContext, case: str
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        user = session.get_one(User, ctx.author.user.id)
        user.role = UserRole.ADMIN
        record = session.scalar(select(UserSession).where(UserSession.user_id == user.id))
        assert record is not None
        if case == "blocked":
            user.is_blocked = True
        elif case == "expired":
            record.created_at = datetime.now(UTC) - timedelta(days=2)
            record.expires_at = datetime.now(UTC) - timedelta(seconds=1)
        elif case == "revoked":
            session.delete(record)
        elif case == "deleted":
            user.role, user.is_blocked, user.deleted_at = UserRole.CUSTOMER, True, datetime.now(UTC)
    if case == "guest":
        ctx.sign_in(None)
    before = ctx.stored()
    status, code = {"blocked": (403, "ACCOUNT_BLOCKED"), "expired": (401, "SESSION_EXPIRED")}.get(
        case, (401, "AUTH_REQUIRED")
    )
    for action, fields in COMMANDS.items():
        assert_error(ctx.command(action, version=1, **fields), status, code)
    assert ctx.stored() == before


@pytest.mark.parametrize("invalid", ["csrf", "origin"])
def test_all_commands_reject_untrusted_requests(
    review_context: ReviewContext, invalid: str
) -> None:
    ctx = review_context
    ctx.sign_in(ctx.admin)
    headers = ctx.catalog.headers
    headers["X-CSRF-Token" if invalid == "csrf" else "Origin"] = "https://other.example"
    before = ctx.stored()
    for action, fields in COMMANDS.items():
        path = f"/api/v1/reviews/{ctx.review_id}"
        if action == "delete":
            result = ctx.catalog.client.delete(path, params={"version": 1}, headers=headers)
        elif action == "update":
            result = ctx.catalog.client.put(path, json={"version": 1, **fields}, headers=headers)
        else:
            result = ctx.catalog.client.post(
                f"/api/v1/admin/reviews/{ctx.review_id}/{action}",
                json={"version": 1, **fields},
                headers=headers,
            )
        assert_error(result, 403, "CSRF_INVALID")
    assert ctx.stored() == before


def test_delete_requires_only_a_valid_version_query_and_no_body(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    path = f"/api/v1/reviews/{ctx.review_id}"
    before = ctx.stored()
    for query in (
        "",
        "?version=0",
        "?version=-1",
        "?version=true",
        "?version=1.0",
        "?version=9007199254740992",
        "?version=1&private-field=private-value",
    ):
        result = ctx.catalog.client.delete(path + query, headers=ctx.catalog.headers)
        assert_error(result, 422, "VALIDATION_ERROR")
        assert "private-" not in result.text
    for body in ('{"version":1}', "null", " "):
        result = ctx.catalog.client.request(
            "DELETE", path + "?version=1", content=body, headers=ctx.catalog.headers
        )
        assert_error(result, 422, "VALIDATION_ERROR")
    assert ctx.stored() == before


def test_mutations_require_valid_ids_versions_and_operation_specific_fields(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    ctx.sign_in(ctx.admin)
    before = ctx.stored()
    assert before is not None
    for method, suffix, fields in (
        ("PUT", f"/reviews/{ctx.review_id}", {"rating": 5}),
        ("POST", f"/admin/reviews/{ctx.review_id}/hide", {"reason": "Причина"}),
        ("POST", f"/admin/reviews/{ctx.review_id}/restore", {}),
    ):
        for version in ({}, {"version": "1"}, {"version": True}, {"version": 1.0}):
            result = ctx.catalog.client.request(
                method, "/api/v1" + suffix, json={**fields, **version}, headers=ctx.catalog.headers
            )
            assert_error(result, 422, "VALIDATION_ERROR")
    for action, command_fields in COMMANDS.items():
        ctx.review_id = 0
        assert_error(ctx.command(action, version=1, **command_fields), 422, "VALIDATION_ERROR")
    ctx.review_id = before["id"]
    assert ctx.stored() == before


@pytest.mark.parametrize("deleted", [False, True])
def test_moderation_allows_blocked_authors_and_excludes_deleted_authors(
    review_context: ReviewContext, deleted: bool
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        author = session.get_one(User, ctx.author.user.id)
        author.is_blocked = True
        if deleted:
            author.deleted_at = datetime.now(UTC)
    ctx.sign_in(ctx.admin)
    before = ctx.stored()
    result = ctx.command("hide", reason="Причина скрытия")
    if deleted:
        assert_error(result, 404, "REVIEW_NOT_FOUND")
        assert ctx.stored() == before
    else:
        assert result.status_code == 200 and result.json()["is_hidden"]


@pytest.mark.parametrize("action", ["update", "hide", "restore"])
def test_body_fields_and_query_parameters_are_an_allowlist(
    review_context: ReviewContext, action: str
) -> None:
    ctx = review_context
    version = prepare(ctx, action)
    before = ctx.stored()
    for field in (
        "user_id",
        "product_id",
        "is_hidden",
        "hidden_reason",
        "hidden_at",
        "hidden_by",
        "created_at",
        "updated_at",
        "private-field",
    ):
        result = ctx.command(
            action, version=version, **COMMANDS[action], **{field: "private-value"}
        )
        assert_error(result, 422, "VALIDATION_ERROR")
        assert "private-" not in result.text
    path = (
        f"/api/v1/reviews/{ctx.review_id}"
        if action == "update"
        else f"/api/v1/admin/reviews/{ctx.review_id}/{action}"
    )
    result = ctx.catalog.client.request(
        "PUT" if action == "update" else "POST",
        path + "?version=1",
        json={"version": version, **COMMANDS[action]},
        headers=ctx.catalog.headers,
    )
    assert_error(result, 422, "VALIDATION_ERROR")
    assert ctx.stored() == before


@pytest.mark.parametrize("case", ["archived", "brand", "sku"])
def test_existing_reviews_remain_editable_and_moderatable_without_public_visibility(
    review_context: ReviewContext, case: str
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        if case == "archived":
            session.get_one(Product, ctx.product_id).status = ProductStatus.ARCHIVED
        elif case == "brand":
            session.get_one(Brand, ctx.catalog.brand.id).is_active = False
        else:
            sku = session.scalar(select(Sku).where(Sku.product_id == ctx.product_id))
            assert sku is not None
            sku.is_active = False
    assert ctx.command("update", version=1, **COMMANDS["update"]).status_code == 200
    ctx.sign_in(ctx.admin)
    assert ctx.command("hide", version=2, **COMMANDS["hide"]).status_code == 200
    assert ctx.command("restore", version=3).status_code == 200
    ctx.sign_in(ctx.author)
    assert ctx.command("delete", version=4).status_code == 204


@pytest.mark.parametrize("action", list(COMMANDS))
def test_lost_response_is_resolved_by_reading_state_before_retry(
    review_context: ReviewContext, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    ctx = review_context
    version = prepare(ctx, action)
    name = {"update": "update_review", "delete": "delete_review"}.get(action, "change_visibility")
    original = getattr(review_changes, name)

    def lose_response(*args: Any, **kwargs: Any) -> object:
        original(*args, **kwargs)
        raise RuntimeError("private-connection-loss-after-commit")

    with monkeypatch.context() as patch:
        patch.setattr(review_changes, name, lose_response)
        result = ctx.command(action, version=version, **COMMANDS[action])
    assert_error(result, 500, "INTERNAL_ERROR")
    assert "private-" not in result.text
    stored = ctx.stored()
    if action == "delete":
        assert stored is None
        assert_error(ctx.command(action, version=version), 404, "REVIEW_NOT_FOUND")
    else:
        assert stored is not None and stored["version"] == version + 1
        assert_error(
            ctx.command(action, version=version, **COMMANDS[action]), 409, "REVIEW_VERSION_CONFLICT"
        )
        assert ctx.stored() == stored
    ctx.sign_in(ctx.author)
    own = ctx.catalog.client.get(f"/api/v1/products/{ctx.product_id}/reviews/me").json()["review"]
    assert (own is None) == (action == "delete")
    if own is not None:
        assert own["version"] == version + 1


@pytest.mark.parametrize(
    ("action", "point"),
    [
        (action, point)
        for action in COMMANDS
        for point in ("flush", "commit", "response")
        if (action, point) != ("delete", "response")
    ],
)
def test_failures_roll_back_the_entire_command(
    review_context: ReviewContext, monkeypatch: pytest.MonkeyPatch, action: str, point: str
) -> None:
    ctx = review_context
    version = prepare(ctx, action)
    before = ctx.stored()
    flush = Session.flush

    def fail(*args: object, **kwargs: object) -> None:
        raise RuntimeError("private-storage-detail")

    def fail_review_flush(session: Session, *args: Any, **kwargs: Any) -> None:
        if any(isinstance(item, ProductReview) for item in [*session.dirty, *session.deleted]):
            fail()
        flush(session, *args, **kwargs)

    with monkeypatch.context() as patch:
        if point == "flush":
            patch.setattr(Session, "flush", fail_review_flush)
        elif point == "commit":
            patch.setattr(Session, "commit", fail)
        else:
            patch.setattr(
                review_changes,
                "own_review_response" if action == "update" else "get_admin_review",
                fail,
            )
        result = ctx.command(action, version=version, **COMMANDS[action])
    assert_error(result, 500, "INTERNAL_ERROR")
    assert "private-" not in result.text
    assert ctx.stored() == before
    retry = ctx.command(action, version=version, **COMMANDS[action])
    assert retry.status_code == (204 if action == "delete" else 200), retry.text


def test_safe_integer_version_limit_does_not_wrap_or_break_deletion(
    review_context: ReviewContext,
) -> None:
    ctx = review_context
    with ctx.database.sessions.begin() as session:
        session.get_one(ProductReview, ctx.review_id).version = 2**53 - 1
    before = ctx.stored()
    assert_error(
        ctx.command("update", version=2**53 - 1, **COMMANDS["update"]),
        409,
        "REVIEW_VERSION_CONFLICT",
    )
    assert ctx.stored() == before
    assert (
        ctx.command("update", version=2**53 - 1, rating=4, comment="Первый отзыв").status_code
        == 200
    )
    assert ctx.command("delete", version=2**53 - 1).status_code == 204
