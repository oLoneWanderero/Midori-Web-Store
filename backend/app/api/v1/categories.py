"""Anonymous access to the public category tree."""

from fastapi import APIRouter

from app.api.dependencies import DatabaseSession
from app.schemas.category import CategoriesResponse, CategoryResponse
from app.services.categories import list_public_categories

router = APIRouter(prefix="/categories", tags=["Catalog"])


@router.get(
    "",
    response_model=CategoriesResponse,
    operation_id="categories_list",
    summary="List public catalog categories",
    description=(
        "Returns a flat list of active categories with active ancestors, without pagination. "
        "Every non-null parent_id references an item in the same response. "
        "Items are ordered by sort_order, then id; a child can precede its parent. "
        "Empty categories are included. IDs are positive JavaScript-safe integers. "
        "No authentication or CSRF token is required."
    ),
)
def get_categories(session: DatabaseSession) -> CategoriesResponse:
    return CategoriesResponse(
        items=[
            CategoryResponse.model_validate(category)
            for category in list_public_categories(session)
        ]
    )
