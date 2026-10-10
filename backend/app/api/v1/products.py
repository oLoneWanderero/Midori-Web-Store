"""Anonymous product search and catalog pagination."""

from typing import Annotated

from fastapi import APIRouter, Query

from app.api.dependencies import DatabaseSession
from app.schemas.product import ProductPageResponse, ProductQuery
from app.services.products import list_public_products

router = APIRouter(prefix="/products", tags=["Catalog"])


@router.get(
    "",
    response_model=ProductPageResponse,
    operation_id="products_list",
    summary="Search public catalog products",
    description=(
        "Lists published products with active category ancestors, brand and SKU. "
        "Category includes active descendants; search matches a literal substring of name or brand "
        "without case sensitivity. Price bounds are inclusive decimal strings. "
        "Availability accounts for reserved stock; exact stock quantities are never returned. "
        "Sorts are stabilized by id; newest uses published_at. Page size is fixed at 12. "
        "Empty or out-of-range pages retain total and the requested page number. "
        "No authentication or CSRF token is required."
    ),
)
def get_products(
    filters: Annotated[ProductQuery, Query()], session: DatabaseSession
) -> ProductPageResponse:
    return list_public_products(session, filters)
