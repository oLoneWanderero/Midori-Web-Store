"""Maintain a small category tree atomically with product reference changes."""

from sqlalchemy import func, select, text
from sqlalchemy.orm import Session, aliased

from app.models import Category, Product, ProductStatus
from app.schemas.admin import AdminCategoryList, AdminCategoryResponse, CategoryInput
from app.services.admin_common import lock_admin
from app.services.staff_catalog_common import conflict, missing, staff_change


def list_categories(session: Session) -> AdminCategoryList:
    child = aliased(Category)
    product_count = select(func.count()).where(Product.category_id == Category.id).scalar_subquery()
    child_count = (
        select(func.count())
        .where(child.parent_id == Category.id, child.is_active.is_(True))
        .scalar_subquery()
    )
    rows = session.execute(
        select(
            Category.id,
            Category.parent_id,
            Category.slug,
            Category.name,
            Category.description,
            Category.is_active,
            Category.updated_at,
            product_count.label("product_count"),
            child_count.label("active_children_count"),
        ).order_by(Category.sort_order, Category.id)
    ).mappings()
    return AdminCategoryList(items=[AdminCategoryResponse.model_validate(row) for row in rows])


def lock_tree(session: Session, token: str | None) -> dict[int, Category]:
    lock_admin(session, token)
    # Serialize tree writers before taking rows in ID order. Product writers take
    # shared category locks; no product row lock is taken here in the opposite order.
    session.execute(text("SELECT pg_advisory_xact_lock(91703, 1)"))
    return {
        category.id: category
        for category in session.scalars(
            select(Category)
            .order_by(Category.id)
            .with_for_update()
            .execution_options(populate_existing=True)
        )
    }


def category_from(tree: dict[int, Category], category_id: int) -> Category:
    if category_id not in tree:
        raise missing("CATEGORY_NOT_FOUND")
    return tree[category_id]


def check_parent(tree: dict[int, Category], parent_id: int | None, category_id: int | None) -> None:
    visited = {category_id}
    while parent_id is not None:
        if parent_id in visited:
            raise conflict("CATEGORY_CYCLE")
        visited.add(parent_id)
        parent = category_from(tree, parent_id)
        if not parent.is_active:
            raise conflict("PARENT_INACTIVE")
        parent_id = parent.parent_id


def subtree_ids(tree: dict[int, Category], category_id: int) -> set[int]:
    children: dict[int, list[int]] = {}
    for category in tree.values():
        if category.parent_id is not None:
            children.setdefault(category.parent_id, []).append(category.id)
    result = {category_id}
    pending = [category_id]
    while pending:
        for child_id in children.get(pending.pop(), []):
            if child_id not in result:
                result.add(child_id)
                pending.append(child_id)
    return result


def read_category(session: Session, category_id: int) -> AdminCategoryResponse:
    return next(item for item in list_categories(session).items if item.id == category_id)


def save_category(
    session: Session, token: str | None, data: CategoryInput, category_id: int | None = None
) -> AdminCategoryResponse:
    with staff_change(session):
        tree = lock_tree(session, token)
        category = category_from(tree, category_id) if category_id is not None else None
        check_parent(tree, data.parent_id, category_id)
        if category is None:
            category = Category(**data.model_dump())
            session.add(category)
        else:
            category.name, category.slug = data.name, data.slug
            category.parent_id, category.description = data.parent_id, data.description
            category.updated_at = func.clock_timestamp()
        session.flush()
        response = read_category(session, category.id)
    return response


def change_category_state(
    session: Session, token: str | None, category_id: int, *, restore: bool
) -> AdminCategoryResponse:
    with staff_change(session):
        tree = lock_tree(session, token)
        category = category_from(tree, category_id)
        if category.is_active == restore:
            raise conflict("CATEGORY_STATE_CONFLICT")
        if restore:
            check_parent(tree, category.parent_id, category_id)
        else:
            ids = subtree_ids(tree, category_id)
            child_count = sum(tree[key].is_active for key in ids if key != category_id)
            product_count = session.scalar(
                select(func.count())
                .select_from(Product)
                .where(Product.category_id.in_(ids), Product.status != ProductStatus.ARCHIVED)
            )
            if child_count or product_count:
                error = conflict("CATEGORY_DEPENDENCY_CONFLICT")
                error.details = {"active_children": child_count, "active_products": product_count}
                raise error
        category.is_active = restore
        category.updated_at = func.clock_timestamp()
        session.flush()
        response = read_category(session, category.id)
    return response


def delete_category(session: Session, token: str | None, category_id: int) -> None:
    with staff_change(session):
        tree = lock_tree(session, token)
        category = category_from(tree, category_id)
        if any(row.parent_id == category_id for row in tree.values()) or session.scalar(
            select(Product.id).where(Product.category_id == category_id).limit(1)
        ):
            raise conflict("CATEGORY_DELETE_DEPENDENCY_CONFLICT")
        session.delete(category)
