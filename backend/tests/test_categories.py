"""Public category responses remain ordered, complete and independent of authentication."""

from collections.abc import Iterator
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Connection, ExecutionContext, event, insert, select, update
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import Settings
from app.db.session import Database
from app.main import create_app
from app.models import Category

pytestmark = pytest.mark.postgres
PATH = "/api/v1/categories"


@pytest.fixture
def app(migrated_database: Database) -> FastAPI:
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False)
    )
    return create_app(settings)


@pytest.fixture
def client(app: FastAPI) -> Iterator[TestClient]:
    with TestClient(app, raise_server_exceptions=False) as browser:
        yield browser


@pytest.fixture
def category_tree(migrated_database: Database) -> None:
    with migrated_database.engine.begin() as connection:
        for category_id, parent_id, order, active in (
            (40, None, 10, True),
            (20, None, 10, True),
            (5, 40, 0, True),
            (8, 40, 2, True),
            (9, 40, 2, True),
            (60, None, 5, True),
            (50, None, 0, False),
            (51, 50, 0, True),
            (52, 51, 0, True),
            (22, 20, 0, False),
            (23, 22, 0, True),
            (24, 23, 0, True),
        ):
            connection.execute(
                insert(Category).values(
                    id=category_id,
                    parent_id=parent_id,
                    slug=f"category-{category_id}",
                    name=f"Категория {category_id}",
                    sort_order=order,
                    is_active=active,
                    description="Описание раздела" if category_id == 40 else None,
                )
            )


def test_only_active_branches_are_public_with_stable_sibling_order(
    client: TestClient, category_tree: None
) -> None:
    response = client.get(PATH)
    assert response.status_code == 200
    assert set(response.json()) == {"items"}
    items = response.json()["items"]
    assert [item["id"] for item in items] == [5, 8, 9, 60, 20, 40]
    assert all(set(item) == {"id", "parent_id", "slug", "name", "description"} for item in items)
    assert items[-1] == {
        "id": 40,
        "parent_id": None,
        "slug": "category-40",
        "name": "Категория 40",
        "description": "Описание раздела",
    }
    assert items[0]["parent_id"] == 40 and items[0]["description"] is None
    by_id = {item["id"]: item for item in items}
    assert len(by_id) == len(items)
    assert len({item["slug"] for item in items}) == len(items)
    for item in items:
        visited: set[int] = set()
        while item["parent_id"] is not None:
            assert item["id"] not in visited
            visited.add(item["id"])
            item = by_id[item["parent_id"]]
    assert client.get(PATH).json() == response.json()
    assert "Set-Cookie" not in response.headers
    assert response.headers["X-Request-ID"]


@pytest.mark.parametrize("inactive_only", [False, True])
def test_empty_catalog_or_only_hidden_categories_returns_an_empty_list(
    client: TestClient, migrated_database: Database, inactive_only: bool
) -> None:
    if inactive_only:
        with migrated_database.sessions.begin() as session:
            root = Category(slug="hidden", name="Скрытая", is_active=False)
            session.add(Category(slug="child", name="Дочерняя", parent=root))
    response = client.get(PATH)
    assert response.status_code == 200
    assert response.json() == {"items": []}


@pytest.mark.parametrize("cookie", [None, "invalid-session"])
def test_public_categories_need_neither_session_nor_csrf(
    client: TestClient, category_tree: None, cookie: str | None
) -> None:
    if cookie is not None:
        client.cookies.set("midori_session", cookie)
        client.cookies.set("csrf_token", "invalid-csrf")
    response = client.get(PATH)
    assert response.status_code == 200
    assert len(response.json()["items"]) == 6
    assert "Set-Cookie" not in response.headers


def test_hiding_and_restoring_a_parent_changes_the_entire_visible_branch(
    client: TestClient, migrated_database: Database, category_tree: None
) -> None:
    before = client.get(PATH).json()
    with migrated_database.engine.begin() as connection:
        connection.execute(update(Category).where(Category.id == 40).values(is_active=False))
    response = client.get(PATH)
    assert response.status_code == 200
    assert [item["id"] for item in response.json()["items"]] == [60, 20]
    with migrated_database.engine.begin() as connection:
        connection.execute(update(Category).where(Category.id == 40).values(is_active=True))
    assert client.get(PATH).json() == before


def test_deep_tree_is_read_with_one_query_without_lazy_parent_loading(
    client: TestClient, migrated_database: Database, app: FastAPI
) -> None:
    with migrated_database.engine.begin() as connection:
        for category_id in range(1, 65):
            connection.execute(
                insert(Category).values(
                    id=category_id,
                    slug=f"level-{category_id}",
                    name=f"Уровень {category_id}",
                    parent_id=category_id - 1 if category_id > 1 else None,
                )
            )
    assert client.get(PATH).status_code == 200
    statements: list[str] = []

    def record_statement(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        statements.append(statement)

    engine = app.state.database.engine
    event.listen(engine, "before_cursor_execute", record_statement)
    try:
        response = client.get(PATH)
    finally:
        event.remove(engine, "before_cursor_execute", record_statement)
    assert response.status_code == 200
    items = response.json()["items"]
    assert [item["id"] for item in items] == list(range(1, 65))
    assert [item["parent_id"] for item in items] == [None, *range(1, 64)]
    assert len(statements) == 1


def test_category_read_does_not_change_stored_fields(
    client: TestClient, migrated_database: Database, category_tree: None
) -> None:
    with migrated_database.engine.connect() as connection:
        before = connection.execute(select(Category.__table__).order_by(Category.id)).all()
    assert client.get(PATH).status_code == 200
    with migrated_database.engine.connect() as connection:
        assert connection.execute(select(Category.__table__).order_by(Category.id)).all() == before


@pytest.mark.parametrize("category_id", [2**53 - 1, 2**53])
def test_category_ids_preserve_javascript_precision_or_reject_the_response(
    client: TestClient, migrated_database: Database, category_id: int
) -> None:
    with migrated_database.sessions.begin() as session:
        session.add(Category(id=category_id, slug="large-id", name="Раздел"))
    response = client.get(PATH)
    if category_id == 2**53 - 1:
        assert response.status_code == 200
        assert response.json()["items"][0]["id"] == category_id
    else:
        assert response.status_code == 500
        assert response.json()["error"]["code"] == "INTERNAL_ERROR"
        assert str(category_id) not in response.text


def test_database_failure_is_safe_and_a_later_request_can_retry(
    client: TestClient, category_tree: None, app: FastAPI
) -> None:
    def fail_query(
        connection: Connection,
        cursor: Any,
        statement: str,
        parameters: Any,
        context: ExecutionContext,
        executemany: bool,
    ) -> None:
        raise SQLAlchemyError("private-database-query-and-credentials")

    engine = app.state.database.engine
    event.listen(engine, "before_cursor_execute", fail_query)
    try:
        response = client.get(PATH)
    finally:
        event.remove(engine, "before_cursor_execute", fail_query)
    assert response.status_code == 500
    assert response.json()["error"]["code"] == "INTERNAL_ERROR"
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert response.headers["Cache-Control"] == "no-store"
    assert "private-" not in response.text
    assert client.get(PATH).status_code == 200
