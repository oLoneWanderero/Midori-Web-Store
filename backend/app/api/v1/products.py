"""Anonymous product search and catalog pagination."""

from typing import Annotated

from fastapi import APIRouter, Path, Query

from app.api.dependencies import DatabaseSession
from app.schemas.product import (
    ProductDetailResponse,
    ProductFiltersResponse,
    ProductPageResponse,
    ProductQuery,
)
from app.services.products import get_public_product, list_product_filters, list_public_products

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
        "Ratings include non-hidden reviews by non-deleted authors, including textless ones. "
        "The average is rounded half up to one decimal; unrated products return null and 0. "
        "rating_min accepts 1 through 5 in steps of 0.1 and compares the raw average inclusively. "
        "Rating filters run before total and pagination and exclude unrated products. "
        "Both rating sorts use raw averages, put unrated products last and break ties by id. "
        "No authentication or CSRF token is required."
    ),
)
def get_products(
    filters: Annotated[ProductQuery, Query()], session: DatabaseSession
) -> ProductPageResponse:
    return list_public_products(session, filters)


@router.get(
    "/filters",
    response_model=ProductFiltersResponse,
    operation_id="products_filters",
    summary="List public catalog filter options",
    description=(
        "Returns unique brands, countries and exact price limits for the entire visible catalog, "
        "including "
        "out-of-stock products. Query filters and pagination do not narrow these dictionaries. "
        "Options are ordered by label, then value. "
        "Empty catalogs return empty lists and a null price range. "
        "No authentication or CSRF token is required."
    ),
)
def get_filters(session: DatabaseSession) -> ProductFiltersResponse:
    return list_product_filters(session)


@router.get(
    "/{slug}",
    response_model=ProductDetailResponse,
    operation_id="products_detail",
    summary="Get a public product by ID or a legacy slug",
    description=(
        "Accepts a positive product ID; existing text slugs remain supported. "
        "Returns a published product with active category ancestors, brand and SKU. "
        "Unknown, hidden and incomplete cards return the same 404 response. "
        "Price and package quantity are exact decimal strings. Availability accounts for "
        "reserved stock; max_quantity is the available purchase limit, capped at 99. "
        "Physical stock, reserved quantities and barcode are never returned. "
        "Images are ordered by primary flag, position and id; no images means an empty list. "
        "Rating aggregates follow catalog summary rules, including null/0 when unrated. "
        "No authentication or CSRF token is required."
    ),
)
def get_product(
    slug: Annotated[str, Path(max_length=200, pattern=r"^[a-z0-9]+(-[a-z0-9]+)*$")],
    session: DatabaseSession,
) -> ProductDetailResponse:
    return get_public_product(session, slug)
