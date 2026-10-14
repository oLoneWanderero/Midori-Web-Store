"""Administrator-only category tree and user access commands."""

from typing import Annotated

from fastapi import APIRouter, Depends, Query, Response

from app.api.dependencies import DatabaseSession, SessionToken, require_roles
from app.api.v1.staff_catalog import EmptyBody, parse_id
from app.core.errors import error_response_docs
from app.models import UserRole
from app.schemas.admin import (
    AdminCategoryList,
    AdminCategoryResponse,
    AdminUserQuery,
    AdminUserResponse,
    CategoryInput,
    UserRoleInput,
)
from app.schemas.staff_catalog import StaffPage
from app.services import admin_categories, admin_users

router = APIRouter(
    prefix="/admin",
    tags=["Administration"],
    dependencies=[Depends(require_roles(UserRole.ADMIN))],
    responses={
        401: error_response_docs("A valid session is required"),
        403: error_response_docs("Administrator access or CSRF protection failed"),
        404: error_response_docs("The requested category or user does not exist"),
        409: error_response_docs("Category dependencies or protected administrator access"),
    },
)


@router.get("/categories", response_model=AdminCategoryList)
def categories(session: DatabaseSession) -> AdminCategoryList:
    return admin_categories.list_categories(session)


@router.post("/categories", response_model=AdminCategoryResponse, status_code=201)
def create_category(
    data: CategoryInput, session: DatabaseSession, token: SessionToken
) -> AdminCategoryResponse:
    return admin_categories.save_category(session, token, data)


@router.put("/categories/{category_id}", response_model=AdminCategoryResponse)
def update_category(
    category_id: str, data: CategoryInput, session: DatabaseSession, token: SessionToken
) -> AdminCategoryResponse:
    return admin_categories.save_category(
        session, token, data, parse_id(category_id, "CATEGORY_NOT_FOUND")
    )


@router.post("/categories/{category_id}/archive", response_model=AdminCategoryResponse)
def archive_category(
    category_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> AdminCategoryResponse:
    return admin_categories.change_category_state(
        session, token, parse_id(category_id, "CATEGORY_NOT_FOUND"), restore=False
    )


@router.post("/categories/{category_id}/restore", response_model=AdminCategoryResponse)
def restore_category(
    category_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> AdminCategoryResponse:
    return admin_categories.change_category_state(
        session, token, parse_id(category_id, "CATEGORY_NOT_FOUND"), restore=True
    )


@router.delete("/categories/{category_id}", status_code=204)
def delete_category(
    category_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> Response:
    admin_categories.delete_category(session, token, parse_id(category_id, "CATEGORY_NOT_FOUND"))
    return Response(status_code=204)


@router.get("/users", response_model=StaffPage[AdminUserResponse])
def users(
    filters: Annotated[AdminUserQuery, Query()], session: DatabaseSession
) -> StaffPage[AdminUserResponse]:
    return admin_users.list_users(session, filters)


@router.patch("/users/{user_id}/role", response_model=AdminUserResponse)
def change_role(
    user_id: str, data: UserRoleInput, session: DatabaseSession, token: SessionToken
) -> AdminUserResponse:
    return admin_users.change_role(session, token, parse_id(user_id, "USER_NOT_FOUND"), data.role)


@router.post("/users/{user_id}/block", response_model=AdminUserResponse)
def block_user(
    user_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> AdminUserResponse:
    return admin_users.change_blocking(
        session, token, parse_id(user_id, "USER_NOT_FOUND"), blocked=True
    )


@router.post("/users/{user_id}/unblock", response_model=AdminUserResponse)
def unblock_user(
    user_id: str, session: DatabaseSession, token: SessionToken, data: EmptyBody = None
) -> AdminUserResponse:
    return admin_users.change_blocking(
        session, token, parse_id(user_id, "USER_NOT_FOUND"), blocked=False
    )
