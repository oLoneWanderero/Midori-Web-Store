"""A published review with independent author, customer, staff and ADMIN sessions."""

from dataclasses import dataclass
from typing import Any

import pytest
from catalog_test_helpers import CatalogContext
from httpx2 import Response
from order_helpers import Account, create_account
from sqlalchemy import select

from app.db.session import Database
from app.models import ProductReview, UserRole


@dataclass
class ReviewContext:
    catalog: CatalogContext
    product_id: int
    review_id: int
    author: Account
    other: Account
    admin: Account

    @property
    def database(self) -> Database:
        return self.catalog.database

    def sign_in(self, actor: Account | None) -> None:
        client = self.catalog.client
        client.cookies.delete("midori_session")
        if actor is not None:
            client.cookies.set("midori_session", actor.token, domain="testserver.local")
        assert client.get("/api/v1/auth/csrf").status_code == 204

    def command(self, action: str, *, version: int = 1, **fields: object) -> Response:
        client, headers = self.catalog.client, self.catalog.headers
        path = f"/api/v1/reviews/{self.review_id}"
        if action == "delete":
            return client.delete(path, params={"version": version}, headers=headers)
        if action == "update":
            return client.put(path, json={"version": version, **fields}, headers=headers)
        return client.post(
            f"/api/v1/admin/reviews/{self.review_id}/{action}",
            json={"version": version, **fields},
            headers=headers,
        )

    def stored(self) -> dict[str, Any] | None:
        with self.database.engine.connect() as connection:
            row = (
                connection.execute(
                    select(ProductReview.__table__).where(ProductReview.id == self.review_id)
                )
                .mappings()
                .one_or_none()
            )
            return dict(row) if row is not None else None

    def public(self) -> dict[str, Any]:
        response = self.catalog.client.get(f"/api/v1/products/{self.product_id}/reviews")
        assert response.status_code == 200, response.text
        result: dict[str, Any] = response.json()
        return result


def assert_private(response: Response) -> None:
    assert response.headers["Cache-Control"] == "no-store"
    assert "cookie" in {name.strip().lower() for name in response.headers["Vary"].split(",")}
    assert "Set-Cookie" not in response.headers


def assert_error(response: Response, status: int, code: str) -> None:
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert response.json()["request_id"] == response.headers["X-Request-ID"]
    assert_private(response)


def add_published_product(ctx: ReviewContext, suffix: str) -> int:
    ctx.sign_in(ctx.catalog.actor)
    product_id = ctx.catalog.create(suffix)["id"]
    assert isinstance(product_id, int)
    response = ctx.catalog.client.post(
        f"/api/v1/staff/products/{product_id}/publish", headers=ctx.catalog.headers
    )
    assert response.status_code == 200, response.text
    return product_id


def publish_review(
    ctx: ReviewContext,
    actor: Account,
    product_id: int,
    *,
    rating: int = 5,
    comment: str | None = None,
) -> dict[str, Any]:
    ctx.sign_in(actor)
    response = ctx.catalog.client.post(
        f"/api/v1/products/{product_id}/reviews",
        json={"rating": rating, "comment": comment},
        headers=ctx.catalog.headers,
    )
    assert response.status_code == 201, response.text
    result: dict[str, Any] = response.json()
    return result


def stored_reviews(ctx: ReviewContext) -> list[dict[str, Any]]:
    with ctx.database.engine.connect() as connection:
        return [
            dict(row)
            for row in connection.execute(
                select(ProductReview.__table__).order_by(ProductReview.id)
            ).mappings()
        ]


@pytest.fixture
def review_context(staff_catalog: CatalogContext) -> ReviewContext:
    catalog = staff_catalog
    product_id = catalog.create()["id"]
    assert isinstance(product_id, int)
    assert (
        catalog.client.post(
            f"/api/v1/staff/products/{product_id}/publish", headers=catalog.headers
        ).status_code
        == 200
    )
    author, other, admin = [
        create_account(catalog.database, catalog.actor.user.password_hash, email=email, role=role)
        for email, role in (
            ("author@example.com", UserRole.CUSTOMER),
            ("other@example.com", UserRole.CUSTOMER),
            ("admin@example.com", UserRole.ADMIN),
        )
    ]
    context = ReviewContext(catalog, product_id, 0, author, other, admin)
    context.sign_in(author)
    created = catalog.client.post(
        f"/api/v1/products/{product_id}/reviews",
        json={"rating": 4, "comment": "Первый отзыв"},
        headers=catalog.headers,
    )
    assert created.status_code == 201, created.text
    context.review_id = created.json()["id"]
    return context
