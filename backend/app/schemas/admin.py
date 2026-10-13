"""Explicit administration inputs and safe category and account representations."""

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, ConfigDict, Field

from app.models import UserRole
from app.schemas.account_order import SafeId
from app.schemas.catalog import Slug, trim_text
from app.schemas.staff_catalog import StaffSearchQuery


class CategoryInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    name: Annotated[
        str, Field(strict=True, min_length=2, max_length=100), BeforeValidator(trim_text)
    ]
    slug: Annotated[Slug, Field(max_length=100)]
    description: Annotated[
        str | None, Field(strict=True, max_length=1000), BeforeValidator(trim_text)
    ] = None
    parent_id: SafeId | None


class AdminCategoryResponse(BaseModel):
    id: SafeId
    parent_id: SafeId | None
    slug: str
    name: str
    description: str | None
    is_active: bool
    product_count: int
    active_children_count: int
    updated_at: datetime


class AdminCategoryList(BaseModel):
    items: list[AdminCategoryResponse]


class AdminUserQuery(StaffSearchQuery):
    role: UserRole | None = None
    status: Literal["active", "blocked"] | None = None


class UserRoleInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    role: UserRole


class AdminUserResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: SafeId
    name: str
    email: str
    role: UserRole
    is_blocked: bool
    created_at: datetime
    updated_at: datetime
