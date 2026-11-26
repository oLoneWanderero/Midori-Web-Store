"""Plan fixtures are representative and the standalone runner refuses populated databases."""

import pytest
from sqlalchemy import func, select

from app.db.session import Database
from app.models import ProductReview, User, UserSession
from app.services.catalog_seed import seed_catalog
from scripts import catalog_plans

pytestmark = pytest.mark.postgres


def test_rating_plan_fixture_has_unrated_hidden_deleted_and_popular_products(
    migrated_database: Database,
) -> None:
    with migrated_database.sessions() as session:
        assert seed_catalog(session, product_count=100).created == 100
        catalog_plans.seed_ratings(session)
        data = catalog_plans.dataset_summary(session)
        assert data["public_products"] == 75
        assert data["users"] == 513 and data["deleted_authors"] == 21
        assert data["blocked_active_authors"] == 41
        assert data["reviews"] == 588 and data["hidden_reviews"] == 139
        assert data["textless_reviews"] == 299
        assert 400 < data["eligible_reviews"] < 449
        assert data["products_without_reviews"] == 20
        assert data["only_hidden_products"] == 10
        assert data["max_reviews_per_product"] == 200
        assert 0 < data["public_rated_products"] <= data["rated_products"] <= 70
        assert session.scalar(select(func.count()).select_from(UserSession)) == 0
        assert (
            session.scalar(
                select(func.count())
                .select_from(ProductReview)
                .where(ProductReview.product_id == 100)
            )
            == 200
        )


def test_plan_runner_refuses_to_seed_or_analyze_an_existing_database(
    migrated_database: Database, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(
        "TEST_DATABASE_URL", migrated_database.engine.url.render_as_string(hide_password=False)
    )
    assert catalog_plans.main() == 1
    assert "empty test database" in capsys.readouterr().err
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(User)) == 0
        assert session.scalar(select(func.count()).select_from(ProductReview)) == 0
