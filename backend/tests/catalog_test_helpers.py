"""Small shared catalog fixtures for staff API and real PostgreSQL races."""

from collections.abc import Iterator
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from order_helpers import Account, create_account
from PIL import Image
from sqlalchemy import select

from app.core.config import Settings
from app.core.passwords import hash_password
from app.db.session import Database
from app.main import create_app
from app.models import (
    Brand,
    Category,
    Inventory,
    Product,
    ProductImage,
    Sku,
    StockMovement,
    UserRole,
)


def image_bytes(format: str = "PNG", size: tuple[int, int] = (24, 24)) -> bytes:
    with Image.new("RGB", size, (40, 120, 70)) as image:
        output = BytesIO()
        image.save(output, format=format)
        return output.getvalue()


@dataclass
class CatalogContext:
    database: Database
    actor: Account
    client: TestClient
    category: Category
    brand: Brand
    settings: Settings

    @property
    def headers(self) -> dict[str, str]:
        return {"Origin": "http://testserver", "X-CSRF-Token": self.client.cookies["csrf_token"]}

    def input(self, suffix: str = "one") -> dict[str, Any]:
        return {
            "name": f"Товар {suffix}",
            "slug": f"product-{suffix}",
            "category_id": self.category.id,
            "brand_id": self.brand.id,
            "country_of_origin": "JP",
            "description": "Описание",
            "manufacturer": "Midori",
            "ingredients": "Материалы",
            "characteristics": {"Тип": "Уход"},
            "sku": {
                "sku": f"MID-{suffix}",
                "barcode": None,
                "price": "120.50",
                "net_quantity": "30",
                "net_unit": "PCS",
            },
        }

    def create(self, suffix: str = "one") -> dict[str, Any]:
        response = self.client.post(
            "/api/v1/staff/products", json=self.input(suffix), headers=self.headers
        )
        assert response.status_code == 201, response.text
        result: dict[str, Any] = response.json()
        return result

    def upload(self, product_id: int, count: int = 1) -> dict[str, Any]:
        response = self.client.post(
            f"/api/v1/staff/products/{product_id}/images",
            headers=self.headers,
            files=[("files", ("../../private.png", image_bytes(), "image/png"))] * count,
        )
        assert response.status_code == 200, response.text
        result: dict[str, Any] = response.json()
        return result

    def state(self) -> list[Any]:
        with self.database.engine.connect() as connection:
            return [
                connection.execute(
                    select(model.__table__).order_by(*model.__table__.primary_key)
                ).all()
                for model in (Product, Sku, Inventory, ProductImage, Brand, StockMovement)
            ]


@pytest.fixture(scope="session")
def catalog_password_hash() -> str:
    return hash_password("test-password-123")


@pytest.fixture
def staff_catalog(
    migrated_database: Database, tmp_path: Path, catalog_password_hash: str
) -> Iterator[CatalogContext]:
    actor = create_account(migrated_database, catalog_password_hash, role=UserRole.STAFF)
    with migrated_database.sessions.begin() as session:
        category = Category(name="Уход", slug="care")
        brand = Brand(name="Мидори", slug="midori")
        session.add_all([category, brand])
    settings = Settings(
        database_url=migrated_database.engine.url.render_as_string(hide_password=False),
        upload_dir=tmp_path / "uploads",
    )
    with TestClient(create_app(settings), raise_server_exceptions=False) as browser:
        browser.cookies.set("midori_session", actor.token)
        assert browser.get("/api/v1/auth/csrf").status_code == 204
        yield CatalogContext(migrated_database, actor, browser, category, brand, settings)
