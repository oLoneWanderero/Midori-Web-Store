"""Safe account listing and serialized administrative access changes."""

from sqlalchemy import delete, func, or_, select, text
from sqlalchemy.orm import Session

from app.models import User, UserRole, UserSession
from app.schemas.admin import AdminUserQuery, AdminUserResponse
from app.schemas.staff_catalog import StaffPage
from app.services.admin_common import lock_admin
from app.services.staff_catalog_common import conflict, missing, page_rows, staff_change


def list_users(session: Session, filters: AdminUserQuery) -> StaffPage[AdminUserResponse]:
    query = select(
        User.id, User.name, User.email, User.role, User.is_blocked, User.created_at, User.updated_at
    ).where(User.deleted_at.is_(None))
    if filters.q:
        query = query.where(
            or_(
                User.name.collate("pg_unicode_fast").icontains(filters.q, autoescape=True),
                User.email.icontains(filters.q, autoescape=True),
            )
        )
    if filters.role is not None:
        query = query.where(User.role == filters.role)
    if filters.status is not None:
        query = query.where(User.is_blocked.is_(filters.status == "blocked"))
    rows, total = page_rows(session, query, filters)
    return StaffPage[AdminUserResponse](
        items=[AdminUserResponse.model_validate(row) for row in rows],
        total=total,
        page=filters.page,
        page_size=filters.page_size,
    )


def lock_target(session: Session, token: str | None, user_id: int) -> User:
    # Acquire the gate before either account row: two administrators changing each
    # other cannot deadlock or decide from the same obsolete administrator count.
    session.execute(text("SELECT pg_advisory_xact_lock(91703, 2)"))
    actor = lock_admin(session, token)
    if actor.id == user_id:
        raise conflict("SELF_ADMIN_CHANGE")
    user = session.scalar(
        select(User)
        .where(User.id == user_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if user is None or user.deleted_at is not None:
        raise missing("USER_NOT_FOUND")
    return user


def protect_last_admin(session: Session, user: User) -> None:
    """Called while the administration gate and target account row are locked."""
    if user.role is not UserRole.ADMIN or user.is_blocked:
        return
    other_id = session.scalar(
        select(User.id)
        .where(
            User.role == UserRole.ADMIN,
            User.is_blocked.is_(False),
            User.deleted_at.is_(None),
            User.id != user.id,
        )
        .limit(1)
    )
    if other_id is None:
        raise conflict("LAST_ADMIN")


def change_role(
    session: Session, token: str | None, user_id: int, role: UserRole
) -> AdminUserResponse:
    with staff_change(session):
        user = lock_target(session, token, user_id)
        if role is not UserRole.ADMIN:
            protect_last_admin(session, user)
        if user.role is not role:
            user.role = role
            user.updated_at = func.clock_timestamp()
        session.flush()
        response = AdminUserResponse.model_validate(user)
    return response


def change_blocking(
    session: Session, token: str | None, user_id: int, *, blocked: bool
) -> AdminUserResponse:
    with staff_change(session):
        user = lock_target(session, token, user_id)
        if blocked:
            protect_last_admin(session, user)
            session.execute(delete(UserSession).where(UserSession.user_id == user.id))
        if user.is_blocked != blocked:
            user.is_blocked = blocked
            user.updated_at = func.clock_timestamp()
        session.flush()
        response = AdminUserResponse.model_validate(user)
    return response
