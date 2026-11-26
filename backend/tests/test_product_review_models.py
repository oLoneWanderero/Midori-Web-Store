"""Review constraints hold in PostgreSQL, including direct SQL and concurrent inserts."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from threading import Barrier

import pytest
from psycopg import Error
from sqlalchemy import delete, func, insert, inspect, select, text, update
from sqlalchemy.exc import DBAPIError, IntegrityError

from app.core.passwords import hash_password
from app.db.session import Database
from app.models import Brand, Category, Product, ProductReview, User, UserRole

pytestmark = pytest.mark.postgres


@dataclass(frozen=True)
class ReviewReferences:
    product_id: int
    other_product_id: int
    author_id: int
    moderator_id: int


@pytest.fixture(scope="module")
def password_hash() -> str:
    return hash_password("review-test-password")


@pytest.fixture
def references(migrated_database: Database, password_hash: str) -> ReviewReferences:
    # Only referenced rows are needed here; product creation and SKU rules have separate tests.
    with migrated_database.sessions.begin() as session:
        category = Category(name="Напитки", slug="drinks")
        brand = Brand(name="Мидори", slug="midori")
        product = Product(
            name="Чай", slug="tea", country_of_origin="JP", category=category, brand=brand
        )
        other = Product(
            name="Кофе", slug="coffee", country_of_origin="JP", category=category, brand=brand
        )
        author = User(name="Автор", email="author@example.test", password_hash=password_hash)
        moderator = User(
            name="Модератор",
            email="moderator@example.test",
            password_hash=password_hash,
            role=UserRole.ADMIN,
        )
        session.add_all([product, other, author, moderator])
        session.flush()
        return ReviewReferences(product.id, other.id, author.id, moderator.id)


def hidden_values(references: ReviewReferences) -> dict[str, object]:
    return {
        "is_hidden": True,
        "hidden_reason": "Нарушение правил публикации",
        "hidden_at": datetime.now(UTC),
        "hidden_by": references.moderator_id,
    }


def test_review_roundtrip_keeps_author_product_and_moderator_separate(
    migrated_database: Database, references: ReviewReferences
) -> None:
    with migrated_database.sessions.begin() as session:
        review = ProductReview(
            product_id=references.product_id,
            user_id=references.author_id,
            rating=5,
            comment="Вкусный чай.\n<script>Обычный текст</script>",
        )
        session.add(review)
    with migrated_database.sessions() as session:
        saved = session.get(ProductReview, review.id)
        assert saved is not None
        assert saved.product.id == references.product_id
        assert saved.author.id == references.author_id
        assert saved.moderator is None
        assert saved.comment == review.comment
        assert saved.version == 1 and not saved.is_hidden
        assert saved.hidden_reason is None
        assert saved.hidden_at is None
        assert saved.hidden_by is None
        assert saved.created_at == saved.updated_at
        assert saved.created_at.utcoffset() == timedelta(0)
        created_at = saved.created_at
    with migrated_database.sessions.begin() as session:
        session.execute(
            update(ProductReview)
            .where(ProductReview.id == review.id)
            .values(**hidden_values(references), version=2)
        )
    with migrated_database.sessions() as session:
        saved = session.get(ProductReview, review.id)
        assert saved is not None and saved.moderator is not None
        assert saved.moderator.id == references.moderator_id
        assert saved.author.id == references.author_id
        assert saved.is_hidden and saved.version == 2
        assert saved.hidden_at is not None and saved.hidden_at.utcoffset() == timedelta(0)
        assert saved.created_at == created_at and saved.updated_at > created_at


@pytest.mark.parametrize("rating", range(1, 6))
def test_direct_sql_applies_defaults_and_accepts_each_rating(
    migrated_database: Database, references: ReviewReferences, rating: int
) -> None:
    with migrated_database.engine.begin() as connection:
        row = (
            connection.execute(
                text(
                    "INSERT INTO product_reviews (product_id, user_id, rating) "
                    "VALUES (:product, :author, :rating) RETURNING *"
                ),
                {
                    "product": references.product_id,
                    "author": references.author_id,
                    "rating": rating,
                },
            )
            .mappings()
            .one()
        )
        assert row["id"] > 0 and row["rating"] == rating
        assert row["version"] == 1 and row["is_hidden"] is False
        assert (
            row["comment"] is row["hidden_reason"] is row["hidden_by"] is row["hidden_at"] is None
        )
        assert row["created_at"] == row["updated_at"]
        assert row["created_at"].utcoffset() == timedelta(0)


def test_comment_limit_counts_unicode_characters_not_bytes(
    migrated_database: Database, references: ReviewReferences
) -> None:
    comment = "🍵" * 2000
    with migrated_database.engine.begin() as connection:
        review_id = connection.scalar(
            insert(ProductReview)
            .values(
                product_id=references.product_id,
                user_id=references.author_id,
                rating=1,
                comment=comment,
            )
            .returning(ProductReview.id)
        )
        assert (
            connection.scalar(
                text("SELECT char_length(comment) FROM product_reviews WHERE id = :id"),
                {"id": review_id},
            )
            == 2000
        )


@pytest.mark.parametrize(
    "changes",
    [
        {"rating": 0},
        {"rating": 6},
        {"rating": None},
        {"version": 0},
        {"version": -1},
        {"version": 9007199254740992},
        {"version": None},
        {"comment": ""},
        {"comment": "   "},
        {"comment": "\t\r\n"},
        {"comment": "🍵" * 2001},
        {"is_hidden": None},
        {"is_hidden": True},
        {"hidden_reason": "Причина"},
        {"hidden_at": datetime(2026, 11, 12, tzinfo=UTC)},
        {"hidden_by": "moderator"},
    ],
)
def test_database_rejects_invalid_values_and_incomplete_hiding(
    migrated_database: Database, references: ReviewReferences, changes: dict[str, object]
) -> None:
    if changes.get("hidden_by") == "moderator":
        changes = {"hidden_by": references.moderator_id}
    values = {"product_id": references.product_id, "user_id": references.author_id, "rating": 4}
    with pytest.raises(IntegrityError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(insert(ProductReview).values(**(values | changes)))
    assert getattr(caught.value.orig, "sqlstate", None) in {"23502", "23514"}
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(ProductReview)) == 0


@pytest.mark.parametrize(
    "changes",
    [
        {"hidden_reason": None},
        {"hidden_reason": "ab"},
        {"hidden_reason": " " * 3},
        {"hidden_reason": "\t\n\r"},
        {"hidden_reason": "x" * 501},
        {"hidden_at": None},
        {"hidden_by": None},
        {"is_hidden": False},
    ],
)
def test_hidden_review_requires_complete_valid_moderation_metadata(
    migrated_database: Database, references: ReviewReferences, changes: dict[str, object]
) -> None:
    values = {
        "product_id": references.product_id,
        "user_id": references.author_id,
        "rating": 4,
        **hidden_values(references),
        **changes,
    }
    with pytest.raises(DBAPIError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(insert(ProductReview).values(**values))
    assert getattr(caught.value.orig, "sqlstate", None) in {"23514", "22001"}


def test_hiding_does_not_free_the_product_author_pair(
    migrated_database: Database, references: ReviewReferences
) -> None:
    with migrated_database.sessions.begin() as session:
        session.add(
            ProductReview(
                product_id=references.product_id,
                user_id=references.author_id,
                rating=4,
                **hidden_values(references),
            )
        )
    with pytest.raises(IntegrityError) as caught, migrated_database.sessions.begin() as session:
        session.add(
            ProductReview(product_id=references.product_id, user_id=references.author_id, rating=5)
        )
    assert isinstance(caught.value.orig, Error)
    assert caught.value.orig.diag.constraint_name == "uq_product_reviews_product_user"
    with migrated_database.sessions.begin() as session:
        session.add_all(
            [
                ProductReview(
                    product_id=references.other_product_id, user_id=references.author_id, rating=5
                ),
                ProductReview(
                    product_id=references.product_id, user_id=references.moderator_id, rating=3
                ),
            ]
        )
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(ProductReview)) == 3


@pytest.mark.parametrize("field", ["product_id", "user_id", "hidden_by"])
def test_review_cannot_reference_missing_product_author_or_moderator(
    migrated_database: Database, references: ReviewReferences, field: str
) -> None:
    values = {
        "product_id": references.product_id,
        "user_id": references.author_id,
        "rating": 4,
        **hidden_values(references),
        field: 9007199254740991,
    }
    with pytest.raises(IntegrityError) as caught, migrated_database.engine.begin() as connection:
        connection.execute(insert(ProductReview).values(**values))
    assert getattr(caught.value.orig, "sqlstate", None) == "23503"


@pytest.mark.parametrize("target", ["product", "author"])
def test_deleting_product_or_author_cascades_only_their_reviews(
    migrated_database: Database, references: ReviewReferences, target: str
) -> None:
    with migrated_database.sessions.begin() as session:
        removed = ProductReview(
            product_id=references.product_id,
            user_id=references.author_id,
            rating=4,
            **hidden_values(references),
        )
        kept = ProductReview(
            product_id=references.other_product_id, user_id=references.moderator_id, rating=3
        )
        session.add_all([removed, kept])
    with migrated_database.sessions.begin() as session:
        if target == "product":
            session.execute(delete(Product).where(Product.id == references.product_id))
        else:
            session.execute(delete(User).where(User.id == references.author_id))
    with migrated_database.sessions() as session:
        assert session.get(ProductReview, removed.id) is None
        assert session.get(ProductReview, kept.id) is not None
        assert session.get(User, references.moderator_id) is not None
        assert session.get(Product, references.other_product_id) is not None


def test_moderator_reference_is_preserved_and_cannot_be_cleared_while_hidden(
    migrated_database: Database, references: ReviewReferences
) -> None:
    with migrated_database.sessions.begin() as session:
        review = ProductReview(
            product_id=references.product_id,
            user_id=references.author_id,
            rating=4,
            **hidden_values(references),
        )
        session.add(review)
    with pytest.raises(IntegrityError), migrated_database.sessions.begin() as session:
        session.execute(delete(User).where(User.id == references.moderator_id))
    with migrated_database.sessions.begin() as session:
        # Account deletion keeps the User row, so this FK remains valid after anonymization.
        session.execute(
            update(User)
            .where(User.id == references.moderator_id)
            .values(
                name="Удалённый пользователь",
                email="deleted-moderator@account.invalid",
                is_blocked=True,
                role=UserRole.CUSTOMER,
                deleted_at=datetime.now(UTC),
            )
        )
    with migrated_database.sessions() as session:
        saved = session.get(ProductReview, review.id)
        assert saved is not None and saved.hidden_by == references.moderator_id
        assert saved.is_hidden and saved.moderator is not None
        assert saved.moderator.deleted_at is not None


def test_concurrent_inserts_keep_one_review_per_product_and_author(
    migrated_database: Database, references: ReviewReferences
) -> None:
    ready = Barrier(2)

    def publish(rating: int) -> str:
        try:
            with migrated_database.engine.begin() as connection:
                ready.wait(timeout=5)
                connection.execute(
                    insert(ProductReview).values(
                        product_id=references.product_id,
                        user_id=references.author_id,
                        rating=rating,
                    )
                )
            return "saved"
        except IntegrityError as error:
            assert isinstance(error.orig, Error)
            assert error.orig.diag.constraint_name == "uq_product_reviews_product_user"
            return "duplicate"

    with ThreadPoolExecutor(max_workers=2) as workers:
        results = [workers.submit(publish, rating) for rating in (4, 5)]
        assert sorted(result.result(timeout=15) for result in results) == ["duplicate", "saved"]
    with migrated_database.sessions() as session:
        assert session.scalar(select(func.count()).select_from(ProductReview)) == 1


def test_review_indexes_support_product_lists_admin_order_and_account_cleanup(
    migrated_database: Database,
) -> None:
    indexes = {
        index["name"]: index
        for index in inspect(migrated_database.engine).get_indexes("product_reviews")
    }
    assert indexes["ix_product_reviews_product_visibility_created"]["column_names"] == [
        "product_id",
        "is_hidden",
        "created_at",
        "id",
    ]
    assert indexes["ix_product_reviews_created"]["column_names"] == ["created_at", "id"]
    assert indexes["ix_product_reviews_user_id"]["column_names"] == ["user_id"]
